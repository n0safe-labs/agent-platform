import { appContract } from '@agent-platform/api-contracts';
import { buildUrl, dependenciesOf, deriveInput, SAMPLES, type SampleRule, type SmokeBodies } from './inputs';
import { isSafeToCall, matchesPrefix, walkContract, type SmokeProcedure } from './walk';

export type SmokeStatus = 'ok' | 'http-error' | 'schema-mismatch' | 'skipped' | 'network-error';
export type SkipKind = 'unsafe' | 'needs-input' | 'external' | 'aborted';

export interface SmokeIssue {
    path: string;
    message: string;
}

export interface SmokeResult {
    name: string;
    method: string;
    path: string;
    status: SmokeStatus;
    external: boolean;
    httpStatus?: number;
    ms?: number;
    /** `http-error`: first 200 characters of the body. `network-error`: the error message. `skipped`: why. */
    detail?: string;
    skipKind?: SkipKind;
    /** `schema-mismatch`: up to 5 issues. */
    issues?: SmokeIssue[];
    url?: string;
}

export interface SmokeSummary {
    total: number;
    ok: number;
    httpError: number;
    schemaMismatch: number;
    networkError: number;
    skipped: number;
    skippedBy: Record<SkipKind, number>;
    /** Procedures marked external (they reach the code host or another outside system). */
    externalProcedures: string[];
}

export interface SmokeReport {
    baseUrl: string;
    results: SmokeResult[];
    summary: SmokeSummary;
    /** The API answered 401: the token is missing, wrong, revoked or expired. The run stopped there. */
    unauthorized: boolean;
    /** True when nothing failed (http-error, schema-mismatch and network-error all count as failures). */
    passed: boolean;
}

export interface RunSmokeOptions {
    baseUrl: string;
    token: string;
    fetch?: typeof fetch;
    /** Router / procedure prefixes, e.g. `['agentJobs', 'knowledge.docs']`. */
    only?: string[];
    skipExternal?: boolean;
    timeoutMs?: number;
    /** Defaults to the real `appContract`. */
    contract?: unknown;
    /** Defaults to the built-in follow-up sample table. */
    samples?: Record<string, SampleRule>;
    onResult?: (result: SmokeResult) => void;
}

const MAX_ISSUES = 5;

export function formatIssuePath(path: ReadonlyArray<PropertyKey>): string {
    return path.length === 0 ? '(root)' : path.map(String).join('.');
}

export async function runSmoke(options: RunSmokeOptions): Promise<SmokeReport> {
    const doFetch = options.fetch ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? 15000;
    const samples = options.samples ?? SAMPLES;
    const all = walkContract(options.contract ?? appContract);
    const byName = new Map(all.map((p) => [p.name, p]));
    const selected = all.filter((p) => matchesPrefix(p.name, options.only));

    const bodies: SmokeBodies = {};
    const called = new Map<string, SmokeResult>();
    let unauthorized = false;

    const call = async (procedure: SmokeProcedure, input: Record<string, unknown>): Promise<SmokeResult> => {
        const base = { name: procedure.name, method: procedure.method, path: procedure.path, external: procedure.external };
        const isGet = procedure.method === 'GET';
        const url = buildUrl(options.baseUrl, procedure, isGet ? input : {});
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const started = Date.now();
        try {
            const response = await doFetch(url, {
                method: procedure.method,
                headers: {
                    authorization: `Bearer ${options.token}`,
                    accept: 'application/json',
                    ...(isGet ? {} : { 'content-type': 'application/json' }),
                },
                body: isGet ? undefined : JSON.stringify(input),
                signal: controller.signal,
            });
            const text = await response.text();
            const ms = Date.now() - started;
            if (response.status === 401) unauthorized = true;
            if (!response.ok) {
                return { ...base, status: 'http-error', httpStatus: response.status, ms, url, detail: text.slice(0, 200) };
            }
            let body: unknown;
            try {
                body = text.length === 0 ? undefined : JSON.parse(text);
            } catch {
                return { ...base, status: 'schema-mismatch', httpStatus: response.status, ms, url, issues: [{ path: '(root)', message: 'response body is not JSON' }] };
            }
            const parsed = procedure.outputSchema ? procedure.outputSchema.safeParse(body) : { success: true as const, data: body };
            if (!parsed.success) {
                const issues = parsed.error.issues.slice(0, MAX_ISSUES).map((i) => ({ path: formatIssuePath(i.path), message: i.message }));
                return { ...base, status: 'schema-mismatch', httpStatus: response.status, ms, url, issues };
            }
            bodies[procedure.name] = body;
            return { ...base, status: 'ok', httpStatus: response.status, ms, url };
        } catch (error) {
            const aborted = controller.signal.aborted;
            const message = aborted ? `timeout after ${timeoutMs}ms` : error instanceof Error ? error.message : String(error);
            return { ...base, status: 'network-error', ms: Date.now() - started, url, detail: message };
        } finally {
            clearTimeout(timer);
        }
    };

    const skipped = (procedure: SmokeProcedure, skipKind: SkipKind, detail: string): SmokeResult => ({
        name: procedure.name,
        method: procedure.method,
        path: procedure.path,
        status: 'skipped',
        external: procedure.external,
        skipKind,
        detail,
    });

    /** Run (once) a procedure, first running what its sample input is built from. */
    const execute = async (procedure: SmokeProcedure): Promise<SmokeResult> => {
        const existing = called.get(procedure.name);
        if (existing) return existing;
        let result: SmokeResult;
        if (!isSafeToCall(procedure)) {
            result = skipped(procedure, 'unsafe', `not safe (${procedure.method})`);
        } else if (options.skipExternal && procedure.external) {
            result = skipped(procedure, 'external', 'external (--skip-external)');
        } else if (unauthorized) {
            result = skipped(procedure, 'aborted', 'aborted: the API answered 401');
        } else {
            called.set(procedure.name, skipped(procedure, 'aborted', 'dependency cycle')); // guards a cyclic sample table
            for (const dep of dependenciesOf(procedure, samples)) {
                const depProcedure = byName.get(dep);
                if (depProcedure) await execute(depProcedure);
            }
            const derived = deriveInput(procedure, bodies, samples);
            result = derived.kind === 'input' ? await call(procedure, derived.input) : skipped(procedure, 'needs-input', derived.reason);
        }
        called.set(procedure.name, result);
        return result;
    };

    const results: SmokeResult[] = [];
    for (const procedure of selected) {
        const result = await execute(procedure);
        results.push(result);
        options.onResult?.(result);
    }
    return { baseUrl: options.baseUrl, results, summary: summarize(results), unauthorized, passed: isPassing(results) };
}

function isPassing(results: SmokeResult[]): boolean {
    return !results.some((r) => r.status === 'http-error' || r.status === 'schema-mismatch' || r.status === 'network-error');
}

export function summarize(results: SmokeResult[]): SmokeSummary {
    const count = (status: SmokeStatus) => results.filter((r) => r.status === status).length;
    const skippedBy: Record<SkipKind, number> = { unsafe: 0, 'needs-input': 0, external: 0, aborted: 0 };
    for (const r of results) if (r.skipKind) skippedBy[r.skipKind] += 1;
    return {
        total: results.length,
        ok: count('ok'),
        httpError: count('http-error'),
        schemaMismatch: count('schema-mismatch'),
        networkError: count('network-error'),
        skipped: count('skipped'),
        skippedBy,
        externalProcedures: results.filter((r) => r.external).map((r) => r.name),
    };
}
