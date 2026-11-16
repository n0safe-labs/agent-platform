// Failure memory: past failures and pitfalls that look like the action about to be taken. The controller may pass them
// (AGENT_FAILURE_MEMORY is JSON), and the loop injects a short warning BEFORE a risky call: one warning per memory per
// run, and only when the words or the paths actually match. Pure matching; the loop owns the injection.
export const RISKY_TOOLS = new Set(['write_file', 'replace_in_file', 'delete_file', 'move_file', 'apply_edits', 'apply_patch', 'synthesize_test', 'run_command', 'run_tests', 'coverage_delta']);

const STOP = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'has', 'are', 'was', 'were', 'not', 'but', 'you', 'your', 'when', 'what', 'how', 'why', 'can', 'should', 'would', 'could', 'into', 'out', 'about', 'after', 'before', 'over', 'under', 'then', 'than', 'them', 'they', 'its', 'our', 'any', 'all', 'use', 'used', 'using', 'make', 'need', 'needs', 'will', 'just', 'also', 'there', 'here', 'been', 'being', 'does', 'did', 'doing']);
export const MAX_FAILURE_MEMORIES = 20;
const MAX_WARNING_CHARS = 700;

/** Lower-case word tokens, light plural stemming, stopwords out. */
export function failureTokens(text) {
    return String(text ?? '')
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter((token) => token.length >= 3 && !STOP.has(token))
        .map((token) => (token.length > 4 && token.endsWith('ies') ? `${token.slice(0, -3)}y` : token.length > 4 && token.endsWith('s') && !token.endsWith('ss') ? token.slice(0, -1) : token));
}

const overlap = (a, b) => {
    const left = new Set(a);
    const right = new Set(b);
    if (!left.size || !right.size) return 0;
    let shared = 0;
    for (const token of left) if (right.has(token)) shared += 1;
    return shared / Math.sqrt(left.size * right.size);
};

const clip = (value, max) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * AGENT_FAILURE_MEMORY -> `[{id, title, detail, paths, tools}]`, bounded. Anything unusable is dropped, never trusted.
 */
export function readFailureMemory(env = process.env) {
    const raw = String(env.AGENT_FAILURE_MEMORY ?? '').trim();
    if (!raw) return [];
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed
        .filter((entry) => entry && typeof entry === 'object' && (typeof entry.title === 'string' || typeof entry.detail === 'string'))
        .slice(0, MAX_FAILURE_MEMORIES)
        .map((entry, index) => ({
            id: (typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `failure-${index + 1}`).slice(0, 80),
            title: clip(entry.title ?? 'A past failure', 200),
            detail: clip(entry.detail ?? entry.body ?? '', 1200),
            paths: (Array.isArray(entry.paths) ? entry.paths : []).filter((value) => typeof value === 'string' && value.trim()).slice(0, 5).map((value) => value.replace(/\\/g, '/').replace(/^\.\//, '').slice(0, 300)),
            tools: (Array.isArray(entry.tools) ? entry.tools : []).filter((value) => typeof value === 'string' && value.trim()).slice(0, 8).map((value) => value.slice(0, 60)),
        }));
}

/** Similar past failures for one action: lexical match plus a strong signal when the memory names the same path or tool. */
export function findSimilarFailures(entries, { context = '', tool = '', paths = [], limit = 3, threshold = 0.2 } = {}) {
    const wanted = failureTokens(context);
    const normalizedPaths = paths.map((value) => String(value).replace(/\\/g, '/').replace(/^\.\//, ''));
    const scored = [];
    for (const entry of entries ?? []) {
        const tokens = failureTokens(`${entry.title} ${entry.detail}`);
        const pathHit = entry.paths?.some((candidate) => normalizedPaths.some((path) => path === candidate || path.endsWith(`/${candidate}`) || candidate.endsWith(`/${path}`)));
        const toolHit = entry.tools?.includes(tool);
        const score = overlap(wanted, tokens) + (pathHit ? 0.35 : 0) + (toolHit ? 0.15 : 0);
        if (score < threshold) continue;
        scored.push({ ...entry, score: Math.round(score * 100) / 100, reason: pathHit ? 'same path' : toolHit ? 'same tool' : 'similar words' });
    }
    scored.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
    return scored.slice(0, Math.max(1, limit));
}

/** The short warning injected before the risky call; null when there is nothing to say. */
export function failureWarning(matches) {
    if (!matches?.length) return null;
    const lines = ['[platform note] Before you act: a previous run failed on something that looks the same.'];
    for (const match of matches.slice(0, 2)) {
        lines.push(`- ${match.title}${match.detail ? `: ${match.detail}` : ''} (memory ${match.id}, ${match.reason})`);
    }
    lines.push('Check that before the call; if it does not apply, say so and continue.');
    const text = lines.join('\n');
    return text.length > MAX_WARNING_CHARS ? `${text.slice(0, MAX_WARNING_CHARS - 1)}…` : text;
}

/**
 * Per-run memory of what was already warned: a warning is shown once, and only for a risky tool. `warningsFor(calls)`
 * returns `{ text, matches }` or null.
 */
export class FailureMemory {
    constructor(entries = [], { limit = 3, threshold = 0.2, risky = RISKY_TOOLS } = {}) {
        this.entries = entries;
        this.limit = limit;
        this.threshold = threshold;
        this.risky = risky;
        this.warned = new Set();
        this.injected = [];
    }

    warningsFor(calls = [], { step = null } = {}) {
        if (!this.entries.length) return null;
        const matches = [];
        for (const call of calls) {
            const name = String(call?.name ?? '');
            if (!this.risky.has(name)) continue;
            const args = call?.args ?? {};
            const paths = [args.path, args.file_path, args.filePath, args.from, args.to, ...(Array.isArray(args.paths) ? args.paths : [])].filter((value) => typeof value === 'string');
            const context = `${name} ${JSON.stringify(args).slice(0, 600)}`;
            for (const match of findSimilarFailures(this.entries, { context, tool: name, paths, limit: this.limit, threshold: this.threshold })) {
                if (this.warned.has(match.id)) continue;
                this.warned.add(match.id);
                matches.push(match);
            }
        }
        if (!matches.length) return null;
        const text = failureWarning(matches);
        this.injected.push({ step, ids: matches.map((match) => match.id), text });
        return { text, matches };
    }
}
