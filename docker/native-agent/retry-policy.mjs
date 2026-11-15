// Per-tool retries: only for read/search work, only on transient failures, with bounded exponential backoff. Writes are
// never retried blindly: a write that timed out may already have happened. A read can fall back to an equivalent tool.
import { canonicalToolName } from './tool-styles.mjs';

export const READ_TOOLS = new Set(['list_files', 'read_file', 'read_many_files', 'search', 'find_files', 'outline', 'repo_map', 'find_symbol', 'find_references', 'project_commands', 'project_guidelines', 'git_status', 'git_diff', 'git_log', 'git_show', 'git_blame', 'diff_summary', 'select_tests', 'changed_tests']);

const TRANSIENT = /(ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAGAIN|EAI_AGAIN|EPIPE|socket hang up|timed? ?out|timeout|temporar(?:il)?y|try again|rate limit|\b(?:429|500|502|503|504|520|522|524|529)\b)/i;

/** The bounded fallback graph: one alternate per tool, never a chain. rg→grep lives inside `search` itself. */
export const FALLBACK_GRAPH = {
    search: { alternates: ['find_files'], note: 'rg then grep inside the tool; find_files for a pattern-shaped query' },
    browser_open: { alternates: ['http_request'], note: 'browser unavailable → plain HTTP GET of the same URL', when: /(not installed|playwright|chromium|browser.*(?:failed|unavailable|could not|not available))/i },
    run_tests: { discovery: true, note: 'no command → discoverProjectCommands lists what the project defines' },
};

/** `attempts` is the total number of tries (1 = no retry); backoff is baseMs * 2^attempt, capped at 8s. */
export function readToolRetryConfig(env = process.env) {
    const int = (name, min, max, fallback) => {
        const value = Number.parseInt(env[name] ?? '', 10);
        return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
    };
    return { attempts: int('AGENT_TOOL_RETRIES', 1, 5, 2), baseMs: int('AGENT_TOOL_RETRY_BASE_MS', 20, 10_000, 250) };
}

const isTransient = (outcome) => !outcome?.ok && TRANSIENT.test(String(outcome?.output ?? ''));

/** The external name of an internal tool in this run's vocabulary, or null. */
function externalName(tools, internal) {
    return (tools.names ?? []).find((name) => canonicalToolName(name) === internal) ?? null;
}

/**
 * A read/search fallback: the same question through a different tool. Style names are resolved against `tools.names`;
 * when the alternate is not offered, there is no fallback.
 */
export function fallbackCall(tools, canonical, args) {
    const candidate = (() => {
        if (canonical === 'read_file' && typeof args?.path === 'string') return ['read_many_files', { paths: [args.path] }];
        if (canonical === 'read_many_files' && Array.isArray(args?.paths)) return ['read_file', { path: args.paths[0] }];
        if (canonical === 'search' && typeof args?.pattern === 'string' && !/[\\^$+(){}[\]|.*?]/.test(args.pattern)) return ['find_files', { pattern: args.pattern }];
        if (canonical === 'find_files' && typeof args?.pattern === 'string' && !/[\\/]/.test(args.pattern)) return ['search', { pattern: args.pattern.replace(/[*?]/g, '') }];
        if (canonical === 'find_symbol' && typeof args?.name === 'string') return ['find_references', { name: args.name, ...(args.path ? { path: args.path } : {}) }];
        if (canonical === 'find_references' && typeof args?.name === 'string') return ['find_symbol', { name: args.name, ...(args.path ? { path: args.path } : {}) }];
        if (canonical === 'browser_open' && typeof args?.url === 'string') return ['http_request', { method: 'GET', url: args.url }];
        return null;
    })();
    if (!candidate) return null;
    const name = externalName(tools, candidate[0]);
    return name ? { name, arguments: candidate[1] } : null;
}

/** Browser-specific fallbacks run for the matching failure only; the rest of the graph is for transient read failures. */
function browserFallbackAllowed(canonical, outcome) {
    const entry = FALLBACK_GRAPH[canonical];
    return Boolean(entry?.when && entry.when.test(String(outcome?.output ?? '')));
}

/**
 * Calls a tool under the retry policy. Returns { outcome, attempts, fallbackUsed, fallbackName }. A non-read tool is
 * called exactly once whatever happens, except a browser failure that is allowed to fall back to HTTP once. A read is
 * retried only for transient failures, then tried once through a fallback. Never more than one alternate.
 */
export async function callToolWithPolicy(tools, name, rawArguments, { config = readToolRetryConfig(), sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    const canonical = canonicalToolName(name);
    const retryable = READ_TOOLS.has(canonical);
    const attempts = retryable ? Math.max(1, Number(config?.attempts) || 1) : 1;
    let outcome;
    let tries = 0;
    for (let attempt = 0; attempt < attempts; attempt++) {
        tries += 1;
        outcome = await tools.call(name, rawArguments);
        if (outcome.ok || !retryable || !isTransient(outcome)) break;
        if (attempt + 1 < attempts) await sleepImpl(Math.min(8000, (Number(config?.baseMs) || 250) * 2 ** attempt));
    }
    const mayFallBack = (retryable && isTransient(outcome)) || browserFallbackAllowed(canonical, outcome);
    if (!mayFallBack || outcome?.ok) return { outcome, attempts: retryable ? tries : 1, fallbackUsed: false };
    let args;
    try {
        args = typeof rawArguments === 'string' && rawArguments.trim() ? JSON.parse(rawArguments) : (rawArguments ?? {});
    } catch {
        args = null;
    }
    const fallback = args ? fallbackCall(tools, canonical, args) : null;
    if (!fallback) return { outcome, attempts: retryable ? tries : 1, fallbackUsed: false };
    const alternate = await tools.call(fallback.name, JSON.stringify(fallback.arguments));
    return { outcome: alternate, attempts: (retryable ? tries : 1) + 1, fallbackUsed: true, fallbackName: fallback.name };
}
