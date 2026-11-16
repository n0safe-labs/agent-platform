// Repository symbol index: regex-heuristic symbols per code file, cached by commit and reused by `outline` and
// `find_symbol`. It is incremental (a file is re-parsed only when its size/mtime moved) and bounded in files, bytes and
// stored length, so a large checkout cannot make it the expensive part of a run.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { outlineLanguage, outlineSource } from './symbols.mjs';

export const DEFAULT_SYMBOL_INDEX_DIR = '.agent-artifacts/symbol-index';
const MAX_INDEX_FILES = 2_000;
const MAX_INDEX_BYTES = 4_000_000;
const MAX_STORED_ENTRIES = 2_500;
const MAX_SYMBOLS_PER_FILE = 500;

/** AGENT_SYMBOL_INDEX: `0` turns the cache off; AGENT_SYMBOL_INDEX_DIR moves it. */
export function readSymbolIndexConfig(env = process.env) {
    return {
        enabled: String(env.AGENT_SYMBOL_INDEX ?? '').trim() !== '0',
        dir: String(env.AGENT_SYMBOL_INDEX_DIR ?? '').trim() || DEFAULT_SYMBOL_INDEX_DIR,
        maxFiles: MAX_INDEX_FILES,
        maxBytes: MAX_INDEX_BYTES,
    };
}

/** The base commit of the checkout, or '' (no git, a temp folder) — the cache key moves with the commit. */
export function gitCommit(root) {
    return new Promise((resolve) => {
        const child = execFile('git', ['rev-parse', 'HEAD'], { cwd: root, timeout: 5_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout) => {
            resolve(error ? '' : String(stdout ?? '').trim().slice(0, 64));
        });
        child.stdin?.end();
    });
}

const stampOf = (file) => `${Math.floor(file.mtimeMs ?? 0)}:${file.size ?? 0}`;
const stable = (value) => (value && typeof value === 'object' && Array.isArray(value.symbols) ? value.symbols : null);

/**
 * A per-commit symbol cache. `files` are `{relative, text, size, mtimeMs}` as `readWorkspaceFiles` returns them; only files
 * whose stamp changed are parsed again. The index is written to `<root>/<dir>/<commit|nogit>.json`, best-effort.
 */
export async function createSymbolIndex({ root, commit = '', dir = DEFAULT_SYMBOL_INDEX_DIR, maxFiles = MAX_INDEX_FILES, maxBytes = MAX_INDEX_BYTES, persist = true, now = Date.now } = {}) {
    const file = path.join(root, dir, `${commit || 'nogit'}.json`);
    const entries = new Map();
    let loaded = false;
    let cached = false;
    let reused = 0;
    let changed = 0;

    async function load() {
        if (loaded) return;
        loaded = true;
        if (!persist) return;
        try {
            const raw = await fs.readFile(file, 'utf8');
            if (raw.length > maxBytes) return;
            const parsed = JSON.parse(raw);
            if (parsed?.commit !== commit || !parsed.entries || typeof parsed.entries !== 'object') return;
            for (const [relative, entry] of Object.entries(parsed.entries).slice(0, maxFiles)) {
                const symbols = stable(entry);
                if (symbols) entries.set(relative, { stamp: String(entry.stamp ?? ''), symbols });
            }
            cached = entries.size > 0;
        } catch { /* no cache yet, or unreadable: start empty */ }
    }

    async function save() {
        if (!persist) return;
        try {
            const stored = {};
            for (const [relative, entry] of [...entries].slice(0, MAX_STORED_ENTRIES)) stored[relative] = { stamp: entry.stamp, symbols: entry.symbols };
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(file, JSON.stringify({ commit, savedAt: now(), entries: stored }));
        } catch { /* best-effort: the in-memory index still works */ }
    }

    async function refresh(files = []) {
        await load();
        reused = 0;
        changed = 0;
        for (const fileEntry of files.slice(0, maxFiles)) {
            const language = outlineLanguage(fileEntry.relative);
            if (!language) continue;
            const stamp = stampOf(fileEntry);
            const prior = entries.get(fileEntry.relative);
            if (prior && prior.stamp === stamp) {
                reused += 1;
                continue;
            }
            entries.set(fileEntry.relative, { stamp, symbols: outlineSource(fileEntry.text, language).slice(0, MAX_SYMBOLS_PER_FILE) });
            changed += 1;
        }
        await save();
        return stats();
    }

    function stats() {
        let symbols = 0;
        for (const entry of entries.values()) symbols += entry.symbols.length;
        return { commit: commit || 'nogit', files: entries.size, symbols, changed, reused, cached };
    }

    await load();

    return {
        refresh,
        stats,
        /** Symbols of one file: the cached ones when the stamp matches, otherwise parsed now and remembered. */
        async symbolsOf(relative, text, fileStat = {}) {
            await load();
            const language = outlineLanguage(relative);
            if (!language) return [];
            const stamp = stampOf(fileStat);
            const prior = entries.get(relative);
            if (prior && prior.stamp === stamp) return prior.symbols;
            const symbols = outlineSource(text, language).slice(0, MAX_SYMBOLS_PER_FILE);
            entries.set(relative, { stamp, symbols });
            changed += 1;
            return symbols;
        },
        /** Definitions of `name` (or its last dotted part) across the indexed files, bounded. */
        async find(name, { limit = 60, prefix = '' } = {}) {
            await load();
            const wanted = [String(name), String(name).split('.').at(-1)].filter(Boolean);
            const hits = [];
            for (const [relative, entry] of entries) {
                if (prefix && relative !== prefix && !relative.startsWith(`${prefix}/`)) continue;
                for (const symbol of entry.symbols) {
                    if (!wanted.includes(symbol.name)) continue;
                    hits.push({ path: relative, line: symbol.line, kind: symbol.kind, name: symbol.name, text: symbol.text });
                    if (hits.length >= limit) return hits;
                }
            }
            return hits;
        },
        async clear() {
            entries.clear();
            loaded = true;
            cached = false;
        },
    };
}
