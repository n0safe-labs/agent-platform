/**
 * The quality console's pure half: which tests a change should run, what a coverage report says about the changed files,
 * a local test skeleton, a mutation plan, flaky-test evidence and a proof-of-fix verdict. Everything takes plain text or
 * job events and returns plain data: no network, no clock, no browser, so it can all be tested.
 */

import { buildSession, type JobEvent, type ToolPart } from './session';
import { diffStat, toolPaths } from './job-view';
import { toolKind } from './tool-view';
import { shellBody, stripAnsi } from './tool-output';

// ---------------------------------------------------------------- paths

const norm = (path: string): string => path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'py', 'go', 'rb', 'rs', 'java', 'kt', 'kts', 'cs', 'php', 'swift', 'scala']);
const TEST_SEGMENT = /(^|\/)(__tests__|tests?|spec)\//;
const TEST_NAME = /(\.(test|spec)\.[a-z]+$)|(^test_.*\.py$)|(_test\.(py|go|rb)$)|(_spec\.rb$)/i;

export function extensionOf(path: string): string {
    const name = norm(path).split('/').pop() ?? '';
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export const isCodeFile = (path: string): boolean => CODE_EXTENSIONS.has(extensionOf(path));
export const isTestFile = (path: string): boolean => TEST_SEGMENT.test(norm(path)) || TEST_NAME.test(norm(path));

const splitName = (path: string): { dir: string; name: string; base: string; ext: string } => {
    const clean = norm(path);
    const slash = clean.lastIndexOf('/');
    const dir = slash < 0 ? '' : clean.slice(0, slash);
    const name = slash < 0 ? clean : clean.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    return { dir, name, base: dot > 0 ? name.slice(0, dot) : name, ext: dot > 0 ? name.slice(dot + 1) : '' };
};

const join = (dir: string, name: string): string => `${dir}/${name}`.replace(/^\/+/, '').replace(/\/{2,}/g, '/');

const cap = <T>(items: T[], limit: number): T[] => items.slice(0, limit);

// ---------------------------------------------------------------- test impact

export type ChangedFile = {
    path: string;
    status: 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
    additions: number;
    deletions: number;
    repository: string;
    /** `publication` is the job's own change set; `tool call` is inferred from what the agent edited. */
    source: 'publication' | 'tool call';
};

export type TestCandidate = {
    path: string;
    forFile: string;
    /** How sure the naming heuristic is; a candidate is never proof that the file exists. */
    confidence: 'likely' | 'possible' | 'unverified';
    reason: string;
};

export type Impact = {
    files: ChangedFile[];
    candidates: TestCandidate[];
    changedTests: string[];
    unverifiedSources: string[];
};

const parseInput = (raw?: string): Record<string, unknown> => {
    if (!raw) return {};
    try {
        const value = JSON.parse(raw);
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch {
        return {};
    }
};

const allTools = (events: readonly JobEvent[]): ToolPart[] => buildSession([...events], false).turns.flatMap((turn) => turn.parts.filter((part): part is ToolPart => part.kind === 'tool'));

/** Files a job changed: its publication change set when it published, plus every edit/write/delete the events show. */
export function changedFilesFromEvents(events: readonly JobEvent[]): ChangedFile[] {
    const session = buildSession([...events], false);
    const byPath = new Map<string, ChangedFile>();
    for (const repository of session.changes) {
        for (const file of repository.files) {
            const path = norm(file.path);
            byPath.set(path, {
                path,
                status: file.status,
                additions: file.additions,
                deletions: file.deletions,
                repository: repository.repository,
                source: 'publication',
            });
        }
    }
    const defaultRepository = session.changes[0]?.repository ?? '';
    for (const tool of allTools(events)) {
        if (tool.isError || tool.status === 'denied') continue;
        const kind = toolKind(tool.name);
        if (kind !== 'edit' && kind !== 'write' && kind !== 'delete' && kind !== 'move') continue;
        const stat = diffStat(tool);
        for (const path of toolPaths(tool)) {
            if (byPath.has(path)) continue;
            byPath.set(path, {
                path,
                status: kind === 'delete' ? 'deleted' : kind === 'write' ? 'added' : kind === 'move' ? 'renamed' : 'modified',
                additions: stat?.additions ?? 0,
                deletions: stat?.deletions ?? 0,
                repository: defaultRepository,
                source: 'tool call',
            });
        }
    }
    return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

const testStem = (path: string): string => {
    const { name, base } = splitName(path);
    if (/\.(test|spec)\./i.test(name)) return base.replace(/\.(test|spec)$/i, '');
    if (/^test_/i.test(name)) return base.replace(/^test_/i, '');
    if (/_test$/i.test(base)) return base.replace(/_test$/i, '');
    if (/_spec$/i.test(base)) return base.replace(/_spec$/i, '');
    return base;
};

/** Test files a job's own test commands named (e.g. `bun test src/a.test.ts`, `pytest tests/test_a.py`). */
export function observedTestFiles(events: readonly JobEvent[]): string[] {
    const found = new Set<string>();
    for (const tool of allTools(events)) {
        if (toolKind(tool.name) !== 'shell') continue;
        const input = parseInput(tool.input);
        const command = typeof input.command === 'string' ? input.command : typeof input.cmd === 'string' ? input.cmd : '';
        for (const raw of command.split(/\s+/)) {
            const token = raw.replace(/^['"`]|['"`]$/g, '').replace(/^\.\//, '');
            if (token && isTestFile(token) && /\.[a-z0-9]+$/i.test(token)) found.add(norm(token));
        }
    }
    return [...found];
}

/** Candidate tests for the changed files, by convention only. A changed test or a test the job ran is stronger. */
export function candidateTests(files: readonly ChangedFile[], observed: readonly string[] = []): TestCandidate[] {
    const changed = new Set(files.map((file) => norm(file.path)));
    const changedTests = [...changed].filter(isTestFile);
    const ranTests = observed.map(norm).filter((path) => isTestFile(path) && /\.[a-z0-9]+$/i.test(path));
    const out: TestCandidate[] = [];
    const seen = new Set<string>();

    const add = (candidate: TestCandidate) => {
        const key = `${candidate.forFile}\u0000${candidate.path}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push(candidate);
    };

    for (const file of changed) {
        if (!isCodeFile(file)) continue;
        if (isTestFile(file)) {
            add({ path: file, forFile: file, confidence: 'likely', reason: 'Changed test file' });
            continue;
        }
        const { dir, base, ext } = splitName(file);
        const matching = changedTests.find((test) => testStem(test) === base);
        if (matching) {
            add({ path: matching, forFile: file, confidence: 'likely', reason: 'Changed test has the same name as this source file' });
        }
        const observedMatch = ranTests.find((test) => testStem(test) === base);
        if (observedMatch) {
            add({ path: observedMatch, forFile: file, confidence: 'likely', reason: 'The job ran this test' });
        }
        const sameDir: Array<[string, TestCandidate['confidence']]> = [];
        if (ext === 'ts' || ext === 'tsx' || ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') {
            const conventional: Array<[string, TestCandidate['confidence']]> = [
                [join(dir, `${base}.test.${ext}`), 'possible'],
                [join(dir, `${base}.spec.${ext}`), 'possible'],
                [join(join(dir, '__tests__'), `${base}.test.${ext}`), 'possible'],
            ];
            sameDir.push(...conventional);
        } else if (ext === 'py') {
            const conventional: Array<[string, TestCandidate['confidence']]> = [
                [join(dir, `test_${base}.py`), 'possible'],
                [join(join(dir, 'tests'), `test_${base}.py`), 'possible'],
            ];
            sameDir.push(...conventional);
        } else if (ext === 'go') {
            sameDir.push([join(dir, `${base}_test.go`), 'possible']);
        } else if (ext === 'rb') {
            sameDir.push([join(dir, `${base}_spec.rb`), 'possible']);
        } else if (ext === 'java' || ext === 'kt' || ext === 'kts' || ext === 'cs') {
            const upper = base.charAt(0).toUpperCase() + base.slice(1);
            sameDir.push([join(dir, `${upper}Test.${ext}`), 'possible']);
        }
        for (const [path, confidence] of sameDir) {
            if (changed.has(path)) continue;
            add({ path, forFile: file, confidence, reason: 'Naming convention (same directory)' });
        }
        const root = dir.replace(/^(src|lib|app)\//, '');
        const rootless = cap([
            [join('tests', `${base}.test.${ext}`), 'unverified'],
            [join('test', `${base}.test.${ext}`), 'unverified'],
            ...(root && root !== dir ? [[join('tests', `${root}/${base}.test.${ext}`), 'unverified'] as [string, TestCandidate['confidence']]] : []),
            ...(ext === 'py' ? [[join('tests', `test_${base}.py`), 'unverified'] as [string, TestCandidate['confidence']]] : []),
        ] as Array<[string, TestCandidate['confidence']]>, 4);
        for (const [path, confidence] of rootless) {
            if (changed.has(path)) continue;
            add({ path, forFile: file, confidence, reason: 'Naming convention (test root)' });
        }
    }

    const rank = { likely: 0, possible: 1, unverified: 2 };
    return out.sort((a, b) => rank[a.confidence] - rank[b.confidence] || a.forFile.localeCompare(b.forFile) || a.path.localeCompare(b.path)).slice(0, 200);
}

export function analyseImpact(events: readonly JobEvent[]): Impact {
    const files = changedFilesFromEvents(events);
    const changedTests = files.map((file) => file.path).filter(isTestFile);
    const candidates = candidateTests(files, observedTestFiles(events));
    const covered = new Set(candidates.map((candidate) => candidate.forFile));
    return {
        files,
        candidates,
        changedTests,
        unverifiedSources: files.filter((file) => isCodeFile(file.path) && !isTestFile(file.path) && !covered.has(file.path)).map((file) => file.path),
    };
}

// ---------------------------------------------------------------- coverage

export type CoverageMetric = { covered: number; total: number; pct: number | null };
export type CoverageFile = { path: string; lines: CoverageMetric; branches: CoverageMetric | null; functions: CoverageMetric | null };
export type CoverageReport = { format: 'json' | 'lcov' | 'table' | 'go' | 'none'; files: CoverageFile[]; total: CoverageMetric | null; warnings: string[] };

const ratio = (covered: number, total: number): number | null => {
    if (!Number.isFinite(covered) || !Number.isFinite(total) || total <= 0) return null;
    return Math.round((Math.max(0, Math.min(covered, total)) / total) * 10000) / 100;
};

const metric = (covered: number, total: number): CoverageMetric => ({ covered, total, pct: ratio(covered, total) });

const pctOf = (raw: unknown): number | null => {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw * 100) / 100;
    if (typeof raw === 'string') {
        const found = /(-?\d+(?:\.\d+)?)\s*%?/.exec(raw);
        if (found) return Math.round(Number(found[1]) * 100) / 100;
    }
    return null;
};

const metricFrom = (raw: unknown): CoverageMetric | null => {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const pct = pctOf(value.pct);
    const total = typeof value.total === 'number' ? value.total : 0;
    const covered = typeof value.covered === 'number' ? value.covered : 0;
    if (pct === null && total <= 0) return null;
    return { covered, total, pct: pct ?? ratio(covered, total) };
};

const sumMetrics = (metrics: CoverageMetric[]): CoverageMetric | null => {
    const real = metrics.filter((entry) => entry.total > 0);
    if (!real.length) return null;
    return metric(real.reduce((sum, entry) => sum + entry.covered, 0), real.reduce((sum, entry) => sum + entry.total, 0));
};

function parseJsonCoverage(text: string): CoverageReport | null {
    if (!text.trimStart().startsWith('{')) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const root = parsed as Record<string, unknown>;
    const files: CoverageFile[] = [];
    let total: CoverageMetric | null = metricFrom(root.total);
    for (const [key, value] of Object.entries(root)) {
        if (key === 'total' || !value || typeof value !== 'object') continue;
        const entry = value as Record<string, unknown>;
        const lines = metricFrom(entry.lines);
        if (!lines) continue;
        files.push({ path: norm(key), lines, branches: metricFrom(entry.branches), functions: metricFrom(entry.functions) });
    }
    if (!files.length && !total) return null;
    total ??= sumMetrics(files.map((file) => file.lines));
    return { format: 'json', files, total, warnings: files.length ? [] : ['The JSON had a total but no per-file entries.'] };
}

function parseLcov(text: string): CoverageReport | null {
    if (!/^SF:/m.test(text)) return null;
    const files: CoverageFile[] = [];
    let current: { path: string; lf?: number; lh?: number; brf?: number; brh?: number; fnf?: number; fnh?: number; da: Array<[number, number]>; brda: Array<[number, number]>; fnda: number[] } | null = null;
    const flush = () => {
        if (!current) return;
        const lf = current.lf ?? current.da.length;
        const lh = current.lh ?? current.da.filter(([, hit]) => hit > 0).length;
        const lines = metric(lh, lf);
        const branches = current.brf !== undefined || current.brda.length ? metric(current.brh ?? 0, current.brf ?? current.brda.length) : null;
        const functions = current.fnf !== undefined || current.fnda.length ? metric(current.fnh ?? current.fnda.filter((hit) => hit > 0).length, current.fnf ?? current.fnda.length) : null;
        files.push({ path: norm(current.path), lines, branches, functions });
        current = null;
    };
    for (const row of text.replace(/\r/g, '').split('\n')) {
        const colon = row.indexOf(':');
        const tag = colon < 0 ? row : row.slice(0, colon);
        const rest = colon < 0 ? '' : row.slice(colon + 1);
        if (tag === 'SF') {
            flush();
            current = { path: rest.trim(), da: [], brda: [], fnda: [] };
        } else if (!current) {
            continue;
        } else if (tag === 'LF') current.lf = Number(rest) || 0;
        else if (tag === 'LH') current.lh = Number(rest) || 0;
        else if (tag === 'BRF') current.brf = Number(rest) || 0;
        else if (tag === 'BRH') current.brh = Number(rest) || 0;
        else if (tag === 'FNF') current.fnf = Number(rest) || 0;
        else if (tag === 'FNH') current.fnh = Number(rest) || 0;
        else if (tag === 'DA') {
            const [line, hit] = rest.split(',').map(Number);
            if (Number.isFinite(line)) current.da.push([line, Number.isFinite(hit) ? hit : 0]);
        } else if (tag === 'BRDA') {
            const parts = rest.split(',');
            const taken = parts[3] === '-' ? 0 : Number(parts[3]);
            if (Number.isFinite(taken)) current.brda.push([Number(parts[0]), taken]);
        } else if (tag === 'FNDA') current.fnda.push(Number(rest.split(',')[0]) || 0);
        else if (tag === 'end_of_record') flush();
    }
    flush();
    if (!files.length) return null;
    return { format: 'lcov', files, total: sumMetrics(files.map((file) => file.lines)), warnings: [] };
}

function parseTableCoverage(text: string): CoverageReport | null {
    const rows = text.replace(/\r/g, '').split('\n').filter((row) => row.includes('|'));
    const headerIndex = rows.findIndex((row) => /%?\s*lines/i.test(row) && row.split('|').length >= 2);
    if (headerIndex < 0) return null;
    const header = rows[headerIndex].split('|').map((cell) => cell.trim().toLowerCase());
    const linesCol = header.findIndex((cell) => cell.includes('lines'));
    const branchCol = header.findIndex((cell) => cell.includes('branch'));
    const functionsCol = header.findIndex((cell) => cell.includes('func'));
    if (linesCol < 0) return null;
    const files: CoverageFile[] = [];
    let total: CoverageMetric | null = null;
    let prefix = '';
    for (const row of rows.slice(headerIndex + 1)) {
        if (!row.trim() || /^[-|\s]+$/.test(row)) continue;
        const cells = row.split('|').map((cell) => cell.trim());
        const name = cells[0];
        if (!name || /^file$/i.test(name)) continue;
        const linePct = pctOf(cells[linesCol]);
        if (name.toLowerCase() === 'all files') {
            if (linePct !== null) total = { covered: Math.round(linePct), total: 100, pct: linePct };
            continue;
        }
        if (name.endsWith('/')) {
            prefix = name;
            continue;
        }
        if (linePct === null) continue;
        const path = name.includes('/') ? name : prefix + name;
        const branchPct = branchCol >= 0 ? pctOf(cells[branchCol]) : null;
        const functionPct = functionsCol >= 0 ? pctOf(cells[functionsCol]) : null;
        files.push({
            path: norm(path),
            lines: { covered: Math.round(linePct), total: 100, pct: linePct },
            branches: branchPct === null ? null : { covered: Math.round(branchPct), total: 100, pct: branchPct },
            functions: functionPct === null ? null : { covered: Math.round(functionPct), total: 100, pct: functionPct },
        });
    }
    if (!files.length && !total) return null;
    total ??= sumMetrics(files.map((file) => file.lines));
    return { format: 'table', files, total, warnings: ['This is a text summary: line counts are percentages, not exact line numbers.'] };
}

function parseGoCoverage(text: string): CoverageReport | null {
    const found = /coverage:\s*([\d.]+)%\s+of statements/i.exec(text);
    if (!found) return null;
    const pct = Number(found[1]);
    const line = { covered: Math.round(pct), total: 100, pct };
    return { format: 'go', files: [], total: line, warnings: ['Only the overall percentage is in this output. Use an lcov or JSON report to see per-file gaps.'] };
}

/** Read an lcov file, an Istanbul `coverage-summary` table or JSON, or a Go coverage line. Pure and total. */
export function parseCoverage(text: string): CoverageReport {
    const source = text.trim();
    if (!source) return { format: 'none', files: [], total: null, warnings: [] };
    return parseJsonCoverage(source) ?? parseLcov(source) ?? parseTableCoverage(source) ?? parseGoCoverage(source) ?? {
        format: 'none',
        files: [],
        total: null,
        warnings: ['This text is not an lcov record, a coverage-summary table or Istanbul JSON.'],
    };
}

export type CoverageMatch = 'exact' | 'suffix' | 'basename' | 'none';
export type CoverageGap = {
    file: string;
    matchedPath: string | null;
    pct: number | null;
    /** Percentage points below the threshold; null when the file is absent or already above it. */
    delta: number | null;
    status: 'pass' | 'below' | 'missing';
    match: CoverageMatch;
};

const basename = (path: string): string => norm(path).split('/').pop() ?? '';

/** The best coverage entry for a changed path: exact wins, then a full suffix, then a basename (marked uncertain). */
export function matchCoverageFile(file: string, coverageFiles: readonly CoverageFile[]): { entry: CoverageFile; match: CoverageMatch } | null {
    const want = norm(file);
    const scored = coverageFiles.flatMap((entry) => {
        const other = norm(entry.path);
        const match: CoverageMatch = other === want ? 'exact' : other.endsWith(`/${want}`) || want.endsWith(`/${other}`) ? 'suffix' : basename(other) === basename(want) ? 'basename' : 'none';
        return match === 'none' ? [] : [{ entry, match, distance: Math.abs(other.length - want.length) }];
    });
    const rank: Record<CoverageMatch, number> = { exact: 0, suffix: 1, basename: 2, none: 3 };
    scored.sort((a, b) => rank[a.match] - rank[b.match] || a.distance - b.distance);
    return scored[0] ? { entry: scored[0].entry, match: scored[0].match } : null;
}

/** Changed source files measured against the gate. Files absent from the report are shown as uncertain, not as failures. */
export function coverageGaps(changedFiles: readonly string[], coverageFiles: readonly CoverageFile[], threshold = 80): CoverageGap[] {
    if (!coverageFiles.length) return [];
    return changedFiles
        .map(norm)
        .filter((file) => isCodeFile(file) && !isTestFile(file))
        .map((file) => {
            const found = matchCoverageFile(file, coverageFiles);
            if (!found) return { file, matchedPath: null, pct: null, delta: null, status: 'missing' as const, match: 'none' as const };
            const pct = found.entry.lines.pct;
            const delta = pct === null ? null : Math.round((threshold - pct) * 100) / 100;
            return {
                file,
                matchedPath: found.entry.path,
                pct,
                delta: delta !== null && delta > 0 ? delta : null,
                status: pct !== null && pct < threshold ? ('below' as const) : ('pass' as const),
                match: found.match,
            };
        });
}

// ---------------------------------------------------------------- test synthesis

export type TestDraft = {
    language: 'typescript' | 'javascript' | 'python' | 'go' | 'unknown';
    fileName: string;
    subject: string;
    content: string;
    notes: string[];
    functions: string[];
};

const codeFromPasted = (text: string): { code: string; file: string | null; diff: boolean } => {
    if (!/^(diff --git|@@|\+\+\+ |--- )/m.test(text)) return { code: text, file: null, diff: false };
    let file: string | null = null;
    const added: string[] = [];
    for (const row of text.replace(/\r/g, '').split('\n')) {
        const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(row);
        if (header) file = header[2];
        const plus = /^\+\+\+ b\/(.+)$/.exec(row);
        if (plus) file = plus[1];
        if (/^\+/.test(row) && !/^\+\+\+/.test(row)) added.push(row.slice(1));
    }
    return { code: added.join('\n'), file, diff: true };
};

const functionNames = (code: string, language: TestDraft['language']): string[] => {
    const names: string[] = [];
    const push = (name: string) => {
        if (!names.includes(name)) names.push(name);
    };
    if (language === 'python') {
        for (const match of code.matchAll(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/gm)) push(match[1]);
    } else if (language === 'go') {
        for (const match of code.matchAll(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/gm)) push(match[1]);
    } else {
        for (const match of code.matchAll(/export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) push(match[1]);
        for (const match of code.matchAll(/export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)) push(match[1]);
        for (const match of code.matchAll(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) push(match[1]);
    }
    return names;
};

const languageOf = (file: string | null, code: string): TestDraft['language'] => {
    const ext = file ? extensionOf(file) : '';
    if (['ts', 'tsx', 'mts', 'cts'].includes(ext)) return 'typescript';
    if (['js', 'jsx', 'mjs', 'cjs'].includes(ext)) return 'javascript';
    if (ext === 'py') return 'python';
    if (ext === 'go') return 'go';
    if (/^\s*(?:async\s+)?def\s+/m.test(code)) return 'python';
    if (/^\s*func\s+/m.test(code)) return 'go';
    if (/:\s*(?:string|number|boolean|unknown|void)\b/.test(code)) return 'typescript';
    return 'unknown';
};

/**
 * A local skeleton for a pasted function or diff. It deliberately throws until a person writes the real expectation:
 * an empty test that passes would look like proof without being any.
 */
export function draftTest(pasted: string, path = ''): TestDraft {
    const extracted = codeFromPasted(pasted);
    const file = path.trim() || extracted.file || '';
    const language = languageOf(file || null, extracted.code);
    const functions = functionNames(extracted.code, language);
    const subject = functions[0] ?? '';
    const notes: string[] = ['Generated locally from the pasted text. Nothing was run and no assertion was inferred.'];
    if (extracted.diff) notes.push('Only added lines from the diff were read.');
    if (!subject) notes.push('No function was detected: fill in the subject and the first case.');
    if (functions.length > 1) notes.push(`Other detected functions: ${functions.slice(1).join(', ')}.`);

    const stem = file ? splitName(file).base : subject || 'subject';
    const modulePath = file ? `./${stem}` : `./${subject || 'module'}`;
    if (language === 'python') {
        const fileName = file ? `${splitName(file).dir ? `${splitName(file).dir}/` : ''}test_${stem}.py` : `test_${subject || 'subject'}.py`;
        const moduleName = file ? file.replace(/\.py$/i, '').replace(/\//g, '.') : stem;
        const content = [
            '"""Draft tests. Nothing here was executed; replace every TODO."""',
            '',
            `from ${moduleName} import ${subject || 'subject'}`,
            '',
            '',
            `def test_${subject || 'subject'}_main():`,
            '    # TODO: arrange one realistic input.',
            `    result = ${subject || 'subject'}(None)`,
            "    assert result is not None  # TODO: state the real expectation",
            '',
            '',
            `def test_${subject || 'subject'}_boundary():`,
            '    # TODO: empty, zero, max, unicode or the smallest valid input.',
            '    raise AssertionError("TODO: write this test")',
            '',
        ].join('\n');
        return { language, fileName, subject: subject || '(not detected)', content, notes, functions };
    }
    if (language === 'go') {
        const exported = subject ? subject.charAt(0).toUpperCase() + subject.slice(1) : 'Subject';
        const fileName = file ? `${splitName(file).dir ? `${splitName(file).dir}/` : ''}${stem}_test.go` : `${stem}_test.go`;
        const content = [
            `package ${splitName(file || 'main.go').dir.split('/').pop() || 'main'}`,
            '',
            'import "testing"',
            '',
            `func Test${exported}Main(t *testing.T) {`,
            '\t// TODO: call the subject with one realistic input and assert the result.',
            '\tt.Fatal("TODO: write this test")',
            '}',
            '',
            `func Test${exported}Boundary(t *testing.T) {`,
            '\t// TODO: empty, zero, max or the smallest valid input.',
            '\tt.Fatal("TODO: write this test")',
            '}',
            '',
        ].join('\n');
        return { language, fileName, subject: subject || '(not detected)', content, notes, functions };
    }
    const ts = language !== 'javascript';
    const fileName = file ? `${splitName(file).dir ? `${splitName(file).dir}/` : ''}${stem}.test.${splitName(file).ext || (ts ? 'ts' : 'js')}` : `${subject || 'subject'}.test.${ts ? 'ts' : 'js'}`;
    const subjectName = subject || 'subject';
    const content = [
        '/** Draft only: generated locally from the pasted code. Nothing ran. */',
        `import { ${subjectName} } from '${modulePath}';`,
        '',
        `describe('${subjectName}', () => {`,
        "    it('handles the main path', () => {",
        '        // TODO: arrange one realistic input.',
        `        const input = ${ts ? 'undefined as never' : 'undefined'};`,
        `        const result = ${subjectName}(input);`,
        '        // Replace the next line with the real expectation.',
        "        throw new Error('TODO: assert the expected result');",
        '    });',
        '',
        "    it('handles the boundary or invalid input', () => {",
        '        // TODO: empty, zero, max, unicode, or a rejected value.',
        "        throw new Error('TODO: write this test');",
        '    });',
        '});',
        '',
    ].join('\n');
    return { language, fileName, subject: subject || '(not detected)', content, notes, functions };
}

// ---------------------------------------------------------------- mutation plan

export type MutationTarget = {
    file: string;
    line: number | null;
    snippet: string;
    operators: string[];
    score: number;
    reason: string;
    confidence: 'high' | 'medium' | 'low';
};

const RISK_PATHS: Array<[RegExp, number, string]> = [
    [/(auth|permission|access|rbac|tenant|session|token|secret|password|crypto)/i, 40, 'security or access boundary'],
    [/(billing|payment|invoice|price|quota|limit|rate[-_]?limit)/i, 35, 'money, quota or rate boundary'],
    [/(validat|sanitiz|parse|decode|schema|policy)/i, 30, 'input or policy boundary'],
    [/(migration|schema)/i, 25, 'data shape change'],
    [/(config|env|setting)/i, 15, 'configuration default'],
];

const LINES: Array<[RegExp, string[]]> = [
    [/\bif\s*\(|\bif\s+|\?.*:/, ['condition boundary', 'negate the condition']],
    [/&&|\|\|/, ['logical AND/OR']],
    [/===|!==|==|!=|<=|>=|<|>/, ['relational boundary']],
    [/\?\?/, ['nullish fallback']],
    [/\breturn\b/, ['return value']],
    [/\s[+\-*/]\s|\+=|-=|\*=|\/=|\+\+|--/, ['arithmetic operator']],
    [/\.(filter|some|every)\(/, ['predicate negation']],
    [/\b(?:true|false)\b/, ['boolean literal']],
];

const lineOperators = (line: string): string[] => LINES.filter(([pattern]) => pattern.test(line)).map(([, operators]) => operators).flat();

/** Where mutation testing is worth the money: risky changed files first, and exact lines when a diff or source was pasted. */
export function mutationTargets(files: readonly string[], pasted = ''): MutationTarget[] {
    const changed = files.map(norm).filter((file) => isCodeFile(file) && !isTestFile(file));
    const targets: MutationTarget[] = [];
    const extracted = codeFromPasted(pasted);
    const fallbackFile = changed.length === 1 ? changed[0] : null;
    let currentFile = extracted.file ?? fallbackFile;
    let lineNo = 0;
    for (const row of extracted.code.replace(/\r/g, '').split('\n')) {
        lineNo += 1;
        const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(row);
        if (header) {
            currentFile = header[2];
            lineNo = 0;
            continue;
        }
        if (!row.trim() || /^(?:\+\+\+|---|@@|index |new file|deleted file)/.test(row)) continue;
        const operators = lineOperators(row);
        if (!operators.length) continue;
        const file = currentFile && changed.some((changedFile) => changedFile.endsWith(`/${currentFile}`) || changedFile === currentFile) ? currentFile : currentFile ?? '(pasted code)';
        targets.push({ file, line: extracted.diff ? null : lineNo, snippet: row.trim().slice(0, 180), operators, score: 100, reason: 'Line with a mutable decision', confidence: 'high' });
        if (targets.length >= 40) break;
    }
    for (const file of changed) {
        const risk = RISK_PATHS.filter(([pattern]) => pattern.test(file));
        const score = 20 + risk.reduce((sum, [, weight]) => sum + weight, 0) + Math.min(20, file.split('/').length * 2);
        targets.push({
            file,
            line: null,
            snippet: '',
            operators: ['condition boundary', 'return value', 'logical operator'],
            score,
            reason: risk.length ? risk.map(([, , reason]) => reason).join('; ') : 'changed code',
            confidence: risk.length ? 'medium' : 'low',
        });
    }
    return targets.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, 40);
}

// ---------------------------------------------------------------- flaky tests

export type TestResult = { name: string; status: 'passed' | 'failed' };
export type TestRun = {
    id: string;
    command: string;
    at: string;
    framework: string;
    tests: TestResult[];
    passed: number;
    failed: number;
    named: boolean;
    /** The raw output, trimmed so it can be attached as before/after evidence. */
    output: string;
};

export type FlakyEntry = {
    name: string;
    fails: number;
    passes: number;
    runs: number;
    verdict: 'flaky' | 'repeated-failure' | 'single-failure' | 'stable';
    confidence: 'high' | 'medium' | 'low';
};

export type FlakyIndex = {
    available: boolean;
    reason: string | null;
    runs: TestRun[];
    entries: FlakyEntry[];
    failingRuns: number;
};

const TEST_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bvitest\b|\bjest\b|\bpytest\b|\bgo\s+test\b|\bcargo\s+test\b|\bmake\s+(?:test|check)\b|\bmvn\s+(?:test|verify)\b|\bgradlew?\s+test\b|\bdotnet\s+test\b|\bphpunit\b|\brspec\b|\bmix\s+test\b/i;
export const isTestCommand = (command: string): boolean => TEST_COMMAND.test(command);

const frameworkOf = (command: string, text: string): string => {
    if (/\bpytest\b/.test(command) || /^\s*FAILED\s+\S+::/m.test(text) || /^\s*PASSED\s+\S+::/m.test(text)) return 'pytest';
    if (/\bgo\s+test\b/.test(command) || /^--- (?:FAIL|PASS):/m.test(text)) return 'go test';
    if (/\bcargo\s+test\b/.test(command) || /^test \S+ \.\.\. (?:ok|FAILED)/m.test(text)) return 'cargo test';
    if (/\brspec\b/.test(command) || /^\s*rspec \.\//m.test(text)) return 'rspec';
    if (/\bjest\b/.test(command)) return 'jest';
    if (/\bvitest\b/.test(command)) return 'vitest';
    if (/^\s*(?:PASS|FAIL)\s+\S+/m.test(text) || /^\s*[✓✔×✕✗]\s+/m.test(text)) return 'vitest/jest';
    return 'test';
};

/** Named tests in a test runner's output, plus its summary counts. Counts with no names stay counts. */
export function parseTestOutput(output: string, command = '', isError = false): Omit<TestRun, 'id' | 'at'> {
    const raw = stripAnsi(output).replace(/\r/g, '');
    const body = shellBody(output);
    const text = body.body || body.stderr || raw;
    const found = new Map<string, TestResult['status']>();
    const set = (name: string, status: TestResult['status']) => {
        const clean = name.trim().replace(/\s+\(\d+\s*ms\)$/, '');
        if (!clean) return;
        const previous = found.get(clean);
        if (previous === 'failed' || !previous) found.set(clean, status);
    };
    const fileMarkers: Array<{ name: string; status: TestResult['status'] }> = [];
    for (const row of text.split('\n')) {
        const file = /^(PASS|FAIL)\s+(\S+)/.exec(row.trim());
        if (file) {
            fileMarkers.push({ name: file[2], status: file[1] === 'PASS' ? 'passed' : 'failed' });
            continue;
        }
        const mark = /^\s*([✓✔×✕✗])\s+(.+)$/.exec(row);
        if (mark) {
            set(mark[2], mark[1] === '✓' || mark[1] === '✔' ? 'passed' : 'failed');
            continue;
        }
        const heading = /^\s*●\s+(.+)$/.exec(row);
        if (heading && !/^console\b/i.test(heading[1])) {
            set(heading[1].split(/\s+›\s+/).join(' › '), 'failed');
            continue;
        }
        const pytestFailed = /^\s*FAILED\s+(\S+)/.exec(row);
        if (pytestFailed) {
            set(pytestFailed[1], 'failed');
            continue;
        }
        const pytestPassed = /^\s*PASSED\s+(\S+)/.exec(row);
        if (pytestPassed) {
            set(pytestPassed[1], 'passed');
            continue;
        }
        const go = /^\s*--- (FAIL|PASS):\s+(\S+)/.exec(row);
        if (go) {
            set(go[2], go[1] === 'PASS' ? 'passed' : 'failed');
            continue;
        }
        const cargo = /^test\s+(\S+)\s+\.\.\.\s+(ok|FAILED)/.exec(row.trim());
        if (cargo) {
            set(cargo[1], cargo[2] === 'ok' ? 'passed' : 'failed');
            continue;
        }
        const rspec = /^\s*rspec\s+(\.\/\S+)\s*#\s*(.+)$/.exec(row);
        if (rspec) set(`${rspec[1]} ${rspec[2]}`, 'failed');
    }
    if (!found.size) for (const marker of fileMarkers) set(marker.name, marker.status);
    const tests = [...found.entries()].map(([name, status]) => ({ name, status }));
    const namedFailed = tests.filter((test) => test.status === 'failed').length;
    const namedPassed = tests.filter((test) => test.status === 'passed').length;
    const summaryFailed = [...text.matchAll(/(\d+)\s+failed\b/gi)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
    const summaryPassed = [...text.matchAll(/(\d+)\s+passed\b/gi)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
    const exit = /^exit code (-?\d+)/m.exec(raw);
    const commandFailed = isError || (exit ? Number(exit[1]) !== 0 : false);
    return {
        command,
        framework: frameworkOf(command, text),
        tests,
        passed: Math.max(summaryPassed, namedPassed),
        failed: Math.max(summaryFailed, namedFailed, commandFailed ? 1 : 0),
        named: tests.length > 0,
        output: raw.slice(-4000),
    };
}

/** Test runs the job actually recorded: a shell tool whose command is a test command. */
export function testRunsFromEvents(events: readonly JobEvent[]): TestRun[] {
    const runs: TestRun[] = [];
    for (const tool of allTools(events)) {
        if (toolKind(tool.name) !== 'shell') continue;
        const input = parseInput(tool.input);
        const command = typeof input.command === 'string' ? input.command : typeof input.cmd === 'string' ? input.cmd : '';
        if (!isTestCommand(command)) continue;
        runs.push({ id: tool.id, at: tool.startedAt, ...parseTestOutput(tool.output ?? '', command, tool.isError === true) });
    }
    return runs.sort((a, b) => a.at.localeCompare(b.at));
}

/** Flaky evidence needs at least two runs that name tests: fail+pass is flaky, fail+fail is a repeat, one fail is not enough. */
export function flakyIndex(events: readonly JobEvent[]): FlakyIndex {
    const runs = testRunsFromEvents(events);
    const failingRuns = runs.filter((run) => run.failed > 0).length;
    if (!runs.length) return { available: false, reason: 'No test command output was recorded in these job events.', runs, entries: [], failingRuns: 0 };
    if (runs.length < 2) return { available: false, reason: `Only one test run was recorded. Flaky detection compares at least two runs.`, runs, entries: [], failingRuns };
    const namedRuns = runs.filter((run) => run.named);
    if (namedRuns.length < 2) return { available: false, reason: 'At least two runs must name their tests to compare them; this job has only one run with named tests.', runs, entries: [], failingRuns };
    if (!failingRuns) return { available: false, reason: 'No failing test was observed in the recorded runs, so there is nothing to index.', runs, entries: [], failingRuns };

    const byName = new Map<string, { fails: number; passes: number; runs: number }>();
    for (const run of runs) {
        const seen = new Set<string>();
        for (const test of run.tests) {
            if (seen.has(test.name)) continue;
            seen.add(test.name);
            const entry = byName.get(test.name) ?? { fails: 0, passes: 0, runs: 0 };
            entry.runs += 1;
            if (test.status === 'failed') entry.fails += 1;
            else entry.passes += 1;
            byName.set(test.name, entry);
        }
    }
    const entries: FlakyEntry[] = [...byName.entries()]
        .filter(([, entry]) => entry.fails > 0)
        .map(([name, entry]) => {
            const verdict: FlakyEntry['verdict'] = entry.fails > 0 && entry.passes > 0 ? 'flaky' : entry.fails > 1 ? 'repeated-failure' : 'single-failure';
            const confidence: FlakyEntry['confidence'] = verdict === 'flaky' && entry.runs >= 3 ? 'high' : verdict === 'repeated-failure' && entry.fails >= 3 ? 'high' : verdict === 'single-failure' ? 'low' : 'medium';
            return { name, ...entry, verdict, confidence };
        });
    const rank = { flaky: 0, 'repeated-failure': 1, 'single-failure': 2, stable: 3 };
    entries.sort((a, b) => rank[a.verdict] - rank[b.verdict] || b.fails - a.fails || a.name.localeCompare(b.name));
    if (!entries.length) return { available: false, reason: 'The runs exited with a failure, but no failing test name was found in the output.', runs, entries, failingRuns };
    return { available: true, reason: null, runs, entries, failingRuns };
}

// ---------------------------------------------------------------- proof of fix

export type ProofEvidence = { beforeCommand: string; beforeOutput: string; afterCommand: string; afterOutput: string };
export type ProofSignal = 'failing' | 'passing' | 'unknown';
export type ProofItem = { id: string; label: string; done: boolean; detail: string };
export type ProofVerdict = 'proven' | 'partial' | 'not-proven';
export type Proof = { verdict: ProofVerdict; signalBefore: ProofSignal; signalAfter: ProofSignal; sameCommand: boolean; items: ProofItem[] };

export const EMPTY_PROOF: ProofEvidence = { beforeCommand: '', beforeOutput: '', afterCommand: '', afterOutput: '' };
export const proofStorageKey = (jobId: string): string => `quality:proof:${jobId || 'none'}`;

/** Strong, visible markers only; a vague "error" in prose must not turn into a verdict. */
export function outputSignal(output: string): ProofSignal {
    const text = stripAnsi(output).replace(/\r/g, '');
    if (!text.trim()) return 'unknown';
    const failed = [...text.matchAll(/(\d+)\s+failed\b/gi)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
    const passed = [...text.matchAll(/(\d+)\s+passed\b/gi)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
    const failing = [...text.matchAll(/(\d+)\s+failing\b/gi)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
    const passing = [...text.matchAll(/(\d+)\s+passing\b/gi)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
    if (failed > 0 || failing > 0) return 'failing';
    if (failed === 0 && failing === 0 && (passed > 0 || passing > 0)) return 'passing';
    if (/\bexit code [1-9]\d*\b/i.test(text) || /\b(?:FAIL|FAILED)\b/.test(text) || /^--- FAIL:/m.test(text) || /\bAssertionError\b/.test(text) || /^\s*not ok\b/m.test(text)) return 'failing';
    if (/\bexit code 0\b/i.test(text) || /^--- PASS:/m.test(text) || /\ball tests? passed\b/i.test(text) || /^\s*PASS\b/m.test(text)) return 'passing';
    return 'unknown';
}

/** The proof checklist: a failing run before, the same command passing after, both attached here. */
export function assessProof(evidence: ProofEvidence): Proof {
    const before = evidence.beforeOutput.trim();
    const after = evidence.afterOutput.trim();
    const signalBefore = outputSignal(before);
    const signalAfter = outputSignal(after);
    const beforeCommand = evidence.beforeCommand.trim();
    const afterCommand = evidence.afterCommand.trim();
    const sameCommand = Boolean(beforeCommand && beforeCommand === afterCommand);
    const items: ProofItem[] = [
        { id: 'before-attached', label: 'A failing check is attached', done: Boolean(before), detail: before ? 'The before output is stored in this browser.' : 'Paste the command output from before the fix.' },
        { id: 'before-fails', label: 'The before output really fails', done: signalBefore === 'failing', detail: signalBefore === 'failing' ? 'Failure markers were found.' : 'Expected a nonzero exit code, FAIL or a "N failed" summary.' },
        { id: 'after-attached', label: 'The passing check is attached', done: Boolean(after), detail: after ? 'The after output is stored in this browser.' : 'Paste the command output from after the fix.' },
        { id: 'after-passes', label: 'The after output really passes', done: signalAfter === 'passing', detail: signalAfter === 'passing' ? 'Pass markers were found.' : 'Expected exit code 0, PASS or a "N passed" summary with no failures.' },
        { id: 'same-command', label: 'Both runs use the same command', done: sameCommand, detail: sameCommand ? 'The comparison is like for like.' : beforeCommand && afterCommand ? 'The commands differ; narrow or repeat one to make the comparison fair.' : 'Fill in both commands.' },
    ];
    const verdict: ProofVerdict = items[0].done && items[1].done && items[3].done && sameCommand ? 'proven' : items[1].done && items[3].done ? 'partial' : 'not-proven';
    return { verdict, signalBefore, signalAfter, sameCommand, items };
}

// ---------------------------------------------------------------- adversarial review

export type ChecklistItem = { id: string; title: string; detail: string; tone: 'plain' | 'warn' | 'err' };

const SENSITIVE = /(auth|permission|access|rbac|tenant|session|token|secret|password|crypto)/i;
const DATA_CHANGE = /(migration|schema|\.sql$)/i;
const CONFIG = /(config|env|setting|\.ya?ml$|\.json$)/i;

/** A review checklist that grows with what the evidence shows, plus the checks that always apply. */
export function adversarialChecks(input: {
    changedFiles: readonly string[];
    gaps: readonly CoverageGap[];
    candidates: readonly TestCandidate[];
    flaky: FlakyIndex;
    proof: Proof;
    mutations: readonly MutationTarget[];
}): ChecklistItem[] {
    const items: ChecklistItem[] = [];
    const add = (id: string, title: string, detail: string, tone: ChecklistItem['tone'] = 'plain') => items.push({ id, title, detail, tone });
    const codeFiles = input.changedFiles.filter((file) => isCodeFile(file) && !isTestFile(file));
    const unmeasured = input.gaps.filter((gap) => gap.status === 'missing').length;
    const below = input.gaps.filter((gap) => gap.status === 'below').length;
    if (!codeFiles.length) add('no-code', 'No changed source file was detected', 'Check whether the job only touched tests, docs or configuration, or whether its events were truncated.', 'warn');
    if (codeFiles.length && !input.candidates.some((candidate) => codeFiles.includes(candidate.forFile))) add('no-candidate', 'No candidate test was found for the changed source', 'The naming heuristic found nothing. Find the real test or add one before claiming coverage.', 'warn');
    if (below) add('coverage-gap', `${below} changed file${below === 1 ? '' : 's'} below the coverage gate`, 'Add cases for the uncovered lines, or explain why the gap is acceptable.', 'err');
    if (unmeasured) add('coverage-missing', `${unmeasured} changed file${unmeasured === 1 ? '' : 's'} absent from the coverage report`, 'The path may be unmatched or unmeasured; do not read that as covered.', 'warn');
    if (input.flaky.available) add('flaky', 'Repeat the flaky evidence', 'Run the suspect tests several times on the same commit; a pass in one run is not proof.', 'warn');
    if (input.proof.verdict !== 'proven') add('proof', 'Attach failing-before/passing-after proof', 'A fix without a reproduced failure and a passing rerun is a guess.', 'err');
    if (input.changedFiles.some((file) => SENSITIVE.test(file))) add('security', 'Attack the access boundary', 'Check denied roles, another tenant, an expired token and the empty identity case.', 'err');
    if (input.changedFiles.some((file) => DATA_CHANGE.test(file))) add('data', 'Check the data change both ways', 'Forward migration, rollback path, and what happens to rows written by the old code.', 'warn');
    if (input.changedFiles.some((file) => CONFIG.test(file))) add('config', 'Check the production default', 'A changed default or key must work where the old value is absent.', 'warn');
    if (input.mutations.some((target) => target.confidence === 'high')) add('mutation', 'Kill the high-value mutations', 'Write an assertion that fails when the changed condition or return value is flipped.', 'plain');
    add('diff', 'Read the whole diff', 'Do not review from the summary or the agent’s description. Read every changed line.');
    add('boundaries', 'Attack the boundaries', 'Empty, zero, one, max, negative, unicode, duplicate and missing values.');
    add('errors', 'Walk the error paths', 'Rejections, timeouts, partial writes and retries are where the bug usually hides.');
    add('callers', 'Look for accidental behavior changes in callers', 'Search every use of the changed function or type, including generated and dynamic call sites.');
    add('suite', 'Run the full suite once', 'Focused tests can pass while an unrelated test breaks.');
    add('cleanup', 'Check for leftovers', 'No debug output, temporary flags, secrets, skipped tests or commented-out assertions.');
    return items;
}
