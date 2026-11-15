// Repository intelligence helpers: bounded walking, symbol/reference search, reverse-import impact analysis, test
// selection and the in-run cache. Pure scoring helpers are separated from the file walk so they can be tested alone.
// Everything here is read-only; the tools in tools.mjs confine the starting path to the workspace before calling in.
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const SKIP_DIRS = new Set(['.git', 'node_modules', '.scope', '.agent-artifacts', 'dist', 'build', 'out', 'coverage', 'vendor', 'target', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.cache', '.turbo', '.yarn', '.idea', '.vs']);
export const MAX_SCAN_FILES = 2_000;
export const MAX_SCAN_BYTES = 250_000;
const MAX_MAP_DIRS = 200;

const LANGUAGE_BY_EXT = new Map([
    ['ts', 'TypeScript'], ['tsx', 'TypeScript'], ['mts', 'TypeScript'], ['cts', 'TypeScript'],
    ['js', 'JavaScript'], ['mjs', 'JavaScript'], ['cjs', 'JavaScript'], ['jsx', 'JavaScript'],
    ['py', 'Python'], ['pyi', 'Python'], ['go', 'Go'], ['rs', 'Rust'], ['rb', 'Ruby'], ['php', 'PHP'],
    ['java', 'Java'], ['kt', 'Kotlin'], ['kts', 'Kotlin'], ['scala', 'Scala'], ['cs', 'C#'], ['fs', 'F#'],
    ['c', 'C'], ['h', 'C'], ['cc', 'C++'], ['cpp', 'C++'], ['cxx', 'C++'], ['hpp', 'C++'],
    ['css', 'CSS'], ['scss', 'CSS'], ['sass', 'CSS'], ['less', 'CSS'], ['html', 'HTML'], ['htm', 'HTML'],
    ['vue', 'Vue'], ['svelte', 'Svelte'], ['swift', 'Swift'], ['dart', 'Dart'], ['lua', 'Lua'],
    ['sh', 'Shell'], ['bash', 'Shell'], ['zsh', 'Shell'], ['ps1', 'PowerShell'],
    ['sql', 'SQL'], ['graphql', 'GraphQL'], ['gql', 'GraphQL'], ['proto', 'Protobuf'],
    ['md', 'Markdown'], ['mdx', 'Markdown'], ['json', 'JSON'], ['jsonc', 'JSON'], ['yaml', 'YAML'], ['yml', 'YAML'], ['toml', 'TOML'],
]);

export const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'mjs', 'cjs', 'jsx', 'py', 'pyi', 'go', 'rs', 'rb', 'php', 'java', 'kt', 'kts', 'scala', 'cs', 'fs', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'swift', 'dart', 'lua', 'sh', 'bash', 'sql']);

const MANIFESTS = new Set(['package.json', 'pnpm-workspace.yaml', 'yarn.lock', 'pnpm-lock.yaml', 'package-lock.json', 'bun.lock', 'bun.lockb', 'tsconfig.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'tox.ini', 'go.mod', 'go.sum', 'Cargo.toml', 'Cargo.lock', 'composer.json', 'Gemfile', 'Gemfile.lock', 'Makefile', 'makefile', 'CMakeLists.txt', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'pom.xml', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'Justfile', 'Taskfile.yml']);

const posix = (value) => String(value).replace(/\\/g, '/').replace(/^\.\//, '');

export function languageOf(file) {
    return LANGUAGE_BY_EXT.get(path.extname(String(file)).slice(1).toLowerCase()) ?? null;
}

/** An in-run LRU cache keyed by an identity + a freshness stamp (mtime/size). A different stamp is a miss. */
export function createCache({ limit = 200 } = {}) {
    const entries = new Map();
    return {
        get(key, stamp) {
            const hit = entries.get(key);
            if (!hit) return undefined;
            if (hit.stamp !== stamp) {
                entries.delete(key);
                return undefined;
            }
            entries.delete(key);
            entries.set(key, hit);
            return hit.value;
        },
        set(key, value, stamp) {
            entries.delete(key);
            entries.set(key, { value, stamp });
            while (entries.size > Math.max(1, limit)) entries.delete(entries.keys().next().value);
        },
        clear() {
            entries.clear();
        },
        get size() {
            return entries.size;
        },
    };
}

const pathDepth = (relative) => (relative === '.' ? 0 : relative.split('/').length);

/**
 * Read the text files under `start` (workspace-relative), in sorted order, bounded by count and bytes.
 * Skips VCS internals, dependency/build folders, symlinks and binary files; never leaves `root`.
 */
export async function readWorkspaceFiles(root, { start = '.', maxFiles = MAX_SCAN_FILES, maxBytes = MAX_SCAN_BYTES, codeOnly = true } = {}) {
    const files = [];
    const base = start && start !== '.' ? posix(start) : '.';
    async function walk(relative) {
        if (files.length >= maxFiles) return;
        let entries;
        try {
            entries = await fs.readdir(path.join(root, relative), { withFileTypes: true });
        } catch {
            return;
        }
        entries.sort((a, b) => (Number(b.isDirectory()) - Number(a.isDirectory())) || a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (files.length >= maxFiles) return;
            if (entry.name === '.git' || SKIP_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
            const child = relative === '.' ? entry.name : `${relative}/${entry.name}`;
            if (entry.isDirectory()) {
                await walk(child);
            } else if (entry.isFile()) {
                if (codeOnly && !CODE_EXTENSIONS.has(path.extname(entry.name).slice(1).toLowerCase())) continue;
                let stat;
                try {
                    stat = await fs.stat(path.join(root, child));
                } catch {
                    continue;
                }
                if (!stat.isFile() || stat.size > maxBytes) continue;
                let text;
                try {
                    text = await fs.readFile(path.join(root, child), 'utf8');
                } catch {
                    continue;
                }
                if (text.includes('\0')) continue;
                files.push({ relative: child, text, size: stat.size, mtimeMs: stat.mtimeMs });
            }
        }
    }
    await walk(base);
    return files;
}

/** A compact map: dirs to `depth`, file/language counts, manifiests and a tree. Bounded by entries. */
export async function buildRepoMap(root, { depth = 3, maxEntries = 400 } = {}) {
    const lines = [];
    const languages = new Map();
    const manifests = [];
    let entriesSeen = 0;
    let files = 0;
    let directories = 0;
    let truncated = false;

    const indent = (level) => '  '.repeat(level);
    async function walk(relative, level) {
        if (entriesSeen >= maxEntries) {
            truncated = true;
            return;
        }
        let listing;
        try {
            listing = await fs.readdir(path.join(root, relative), { withFileTypes: true });
        } catch {
            return;
        }
        listing.sort((a, b) => (Number(b.isDirectory()) - Number(a.isDirectory())) || a.name.localeCompare(b.name));
        for (const entry of listing) {
            if (entriesSeen >= maxEntries) {
                truncated = true;
                return;
            }
            if (entry.name === '.git' || SKIP_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
            const child = relative === '.' ? entry.name : `${relative}/${entry.name}`;
            if (entry.isDirectory()) {
                directories += 1;
                entriesSeen += 1;
                if (level >= depth || directories > MAX_MAP_DIRS) {
                    const count = await fs.readdir(path.join(root, child)).then((all) => all.length, () => 0);
                    lines.push(`${indent(level)}${entry.name}/ (${count} entries, not expanded)`);
                    continue;
                }
                lines.push(`${indent(level)}${entry.name}/`);
                await walk(child, level + 1);
            } else if (entry.isFile()) {
                files += 1;
                entriesSeen += 1;
                const language = languageOf(entry.name) ?? (path.extname(entry.name).slice(1).toLowerCase() || 'no extension');
                languages.set(language, (languages.get(language) ?? 0) + 1);
                if (MANIFESTS.has(entry.name) && manifests.length < 24) manifests.push(child);
                lines.push(`${indent(level)}${entry.name}`);
            }
        }
    }
    await walk('.', 0);

    const ranked = [...languages.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12);
    const header = [
        `repository map of . (depth ${depth}, at most ${maxEntries} entries; .git, node_modules, build output and .scope skipped)`,
        `files: ${files}, directories: ${directories}`,
        `languages: ${ranked.map(([language, count]) => `${language} ${count}`).join(', ') || 'none'}`,
        `key manifests: ${manifests.join(', ') || 'none found in the visited levels'}`,
        'tree:',
    ];
    lines.push(truncated ? `[truncated at ${entriesSeen} entries: raise max_entries or lower depth for a different view]` : '');
    return [...header, ...lines].filter((line, index, all) => line !== '' || index < all.length - 1).join('\n');
}

export function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function definitionPatterns(name) {
    const n = escapeRegExp(name);
    return [
        new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:(?:public|private|protected|internal|static|abstract|final|sealed|partial|async|override|virtual|readonly|synchronized|native|open|data)\\s+)*(?:function\\s*\\*?|class|interface|type|enum|record|struct|trait|union|module|namespace|def|fn|func|fun|const|let|var|val)\\s+${n}\\b`),
        new RegExp(`^\\s*(?:(?:public|private|protected|static|async|override|get|set|readonly|abstract|final|synchronized|native|virtual)\\s+)*${n}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?:(?::\\s*[^{;=]+)?\\s*(?:\\{|=>)\\s*$|:\\s*[^{;=]+\\s*;\\s*$)`),
        new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${n}\\s*(?::[^=]+)?=`),
        new RegExp(`^\\s*(?:async\\s+)?def\\s+${n}\\b`),
        new RegExp(`^\\s*func\\s+(?:\\([^)]*\\)\\s*)?${n}\\b`),
        new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?fn\\s+${n}\\b`),
    ];
}

/** Likely definitions of `name` in one file: [{line, text}]. Regex heuristics, bounded per file. */
export function definitionsInText(text, name, { perFile = 5 } = {}) {
    const patterns = definitionPatterns(name);
    const out = [];
    const lines = String(text).split('\n');
    for (let index = 0; index < lines.length && out.length < perFile; index++) {
        const line = lines[index];
        if (line.length > 400) continue;
        if (patterns.some((pattern) => pattern.test(line))) out.push({ line: index + 1, text: line.trimEnd() });
    }
    return out;
}

/** Lines that use `name` as a whole identifier: [{line, text}]. */
export function referencesInText(text, name, { perFile = 5 } = {}) {
    const pattern = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`);
    const out = [];
    const lines = String(text).split('\n');
    for (let index = 0; index < lines.length && out.length < perFile; index++) {
        const line = lines[index];
        if (line.length > 400 || !pattern.test(line)) continue;
        out.push({ line: index + 1, text: line.trimEnd() });
    }
    return out;
}

/** Import specifiers a file could use for `target`, seen from `from`. Pure. */
export function moduleSpecifiersFor(targetRelative, fromRelative, { packageName = '' } = {}) {
    const target = posix(targetRelative);
    const from = posix(fromRelative);
    if (!target || !from) return [];
    const fromDir = path.posix.dirname(from);
    let relative = path.posix.relative(fromDir === '.' ? '' : fromDir, target);
    if (!relative.startsWith('.')) relative = `./${relative}`;
    const ext = path.posix.extname(target);
    const withoutExt = ext ? target.slice(0, -ext.length) : target;
    const relativeNoExt = ext && relative.endsWith(ext) ? relative.slice(0, -ext.length) : relative;
    const out = new Set([relative, relativeNoExt]);
    for (const alias of ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx']) out.add(relativeNoExt + alias);
    const base = path.posix.basename(withoutExt);
    if (base === 'index' || base === '__init__') {
        const directory = path.posix.dirname(relativeNoExt);
        if (directory && directory !== '.') out.add(directory);
    }
    out.add(target);
    out.add(withoutExt);
    if (base.length >= 1) out.add(base);
    if (packageName) out.add(`${packageName}/${withoutExt}`);
    if (target.endsWith('.py')) {
        const dotted = target.replace(/\.py$/, '').replace(/\/__init__$/, '').replace(/\//g, '.');
        if (dotted) out.add(dotted);
        if (base !== '__init__' && base.length >= 1) out.add(base);
    }
    return [...out].filter((specifier) => typeof specifier === 'string' && specifier.length >= 1);
}

/** Quoted/imported specifiers of one file, first occurrence: Map(specifier -> {line, text}). */
export function importSpecifierMap(text) {
    const found = new Map();
    const lines = String(text).split('\n');
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (line.length > 500) continue;
        if (!/\b(?:import|require|from|include|use|using|export)\b/.test(line)) continue;
        const offer = (specifier) => {
            if (specifier && !found.has(specifier)) found.set(specifier, { line: index + 1, text: line.trimEnd() });
        };
        for (const match of line.matchAll(/['"]([^'"\n]{1,200})['"]/g)) offer(match[1]);
        const python = /^\s*(?:from\s+([A-Za-z_][\w.]*)\s+import|import\s+([A-Za-z_][\w.]*))/.exec(line);
        if (python) offer(python[1] ?? python[2]);
    }
    return found;
}

/** First import/require line of `text` that names one of `specifiers`: {line, text, specifier} or null. */
export function referenceEvidence(text, specifiers) {
    const wanted = new Set(specifiers.map((specifier) => String(specifier).replace(/\\/g, '/')).filter(Boolean));
    if (!wanted.size) return null;
    const found = importSpecifierMap(text);
    for (const specifier of wanted) {
        const hit = found.get(specifier) ?? found.get(specifier.replace(/^\.\//, ''));
        if (hit) return { ...hit, specifier };
    }
    return null;
}

const TEST_DIR = /(^|\/)(__tests__|tests?|specs?|e2e|cypress|testdata)\//i;

export function isTestPath(file) {
    const value = posix(file);
    if (TEST_DIR.test(value)) return true;
    const name = path.posix.basename(value);
    return (
        /\.(test|spec)\.[cm]?[jt]sx?$/i.test(name) ||
        /\.(test|spec)\.[A-Za-z0-9]+$/i.test(name) ||
        /^(test|spec)_.*\.py$/i.test(name) ||
        /_test\.(py|go|rs|exs)$/i.test(name) ||
        /Tests?\.(java|kt|cs|php)$/i.test(name) ||
        /_spec\.rb$/i.test(name)
    );
}

/** The module a test file exercises: its name without test markers and extension. */
export function testStem(file) {
    const base = path.posix.basename(posix(file));
    let stem = base.replace(/\.[^.]+$/, '');
    stem = stem.replace(/\.(test|spec)$/i, '').replace(/^(test|spec)_/i, '').replace(/_(test|spec|tests|specs)$/i, '').replace(/(Test|Tests|Spec|Specs)$/i, '');
    if (stem.toLowerCase() === 'index') return path.posix.basename(path.posix.dirname(posix(file)));
    return stem;
}

const moduleStem = (file) => {
    const base = path.posix.basename(posix(file)).replace(/\.[^.]+$/, '');
    return base.toLowerCase() === 'index' ? path.posix.basename(path.posix.dirname(posix(file))) : base;
};

/**
 * Rank test files for changed paths (pure). Candidates are paths or {path, text}; text enables import evidence.
 * Returns [{path, score, reasons}] highest first, at most `limit`.
 */
export function selectTests(changedPaths, candidates, { limit = 20, packageName = '' } = {}) {
    const changed = changedPaths.map((entry) => posix(entry)).filter(Boolean);
    if (!changed.length) return [];
    const scored = [];
    for (const candidate of candidates) {
        const file = typeof candidate === 'string' ? candidate : candidate?.path;
        if (!file || !isTestPath(file)) continue;
        const text = typeof candidate === 'string' ? null : candidate.text;
        const score = { path: posix(file), score: 0, reasons: [] };
        const stem = testStem(file);
        for (const target of changed) {
            if (posix(target) === posix(file)) {
                score.reasons.push(`is a changed test (${target})`);
                score.score += 20;
                continue;
            }
            const targetStem = moduleStem(target);
            const targetBase = path.posix.basename(posix(target));
            const sameDirectory = path.posix.dirname(posix(file)) === path.posix.dirname(posix(target));
            if (targetStem.length >= 1 && stem.toLowerCase() === targetStem.toLowerCase()) {
                score.reasons.push(`same module name as ${target}`);
                score.score += 10;
            } else if (targetStem.length >= 3 && (stem.toLowerCase().includes(targetStem.toLowerCase()) || targetStem.toLowerCase().includes(stem.toLowerCase()))) {
                score.reasons.push(`test name covers ${target}`);
                score.score += 6;
            } else if (sameDirectory) {
                score.reasons.push(`same directory as ${target}`);
                score.score += 2;
            }
            if (targetBase.toLowerCase() === stem.toLowerCase() && targetStem.length < 3) score.score += 1;
            if (text) {
                const hit = referenceEvidence(text, moduleSpecifiersFor(target, file, { packageName }));
                if (hit) {
                    score.reasons.push(`imports ${target} (line ${hit.line})`);
                    score.score += 8;
                }
            }
        }
        if (score.score > 0) scored.push(score);
    }
    scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return scored.slice(0, Math.max(1, limit));
}

/** Parse `git status --porcelain` output into workspace-relative paths (renames use the new name). */
export function changedPathsFromStatus(output) {
    const paths = [];
    for (const line of String(output ?? '').split('\n')) {
        if (line.length < 4) continue;
        let rest = line.slice(3);
        const rename = rest.split(' -> ');
        rest = rename.length === 2 ? rename[1] : rest;
        const cleaned = rest.replace(/^"(.*)"$/, '$1').trim();
        if (!cleaned || cleaned.startsWith('.scope/') || cleaned.startsWith('.agent-artifacts/')) continue;
        if (!paths.includes(cleaned)) paths.push(cleaned);
    }
    return paths;
}
