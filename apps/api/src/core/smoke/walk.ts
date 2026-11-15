import { isContractProcedure } from '@orpc/contract';

/** The slice of a zod schema the smoke test uses (works for any schema with a zod-style `safeParse`). */
export interface SmokeSchema {
    safeParse(value: unknown): { success: true; data: unknown } | { success: false; error: { issues: Array<{ path: ReadonlyArray<PropertyKey>; message: string }> } };
}

export interface SmokeProcedure {
    /** Dotted router path, e.g. `agentJobs.list`. */
    name: string;
    method: string;
    /** HTTP path with every router prefix applied, always starting with one `/` and without a trailing one. */
    path: string;
    inputSchema?: SmokeSchema;
    outputSchema?: SmokeSchema;
    /** The contract route carries an `x-smoke-safe` hint: a non-GET procedure that is safe to call. */
    smokeSafe: boolean;
    /** Reaches the code host or another outside system (slow, rate limited, may fail for reasons unrelated to the API). */
    external: boolean;
}

/**
 * Procedures that call out to a code host, an AI provider or another outside system. `--skip-external` leaves them out.
 * Matched by exact name or by `prefix.`.
 */
export const EXTERNAL_PROCEDURES: readonly string[] = [
    'codeHost.botCheckName',
    'codeHost.workItems',
    'codeHost.repositories',
    'codeHost.labels',
    'codeHost.branches',
    'codeHost.people',
    'codeHost.projects',
    'agentJobs.assignItems',
    'agentJobs.similar',
    'plugins.models',
    'plugins.fieldOptions',
    'insights',
];

export function isExternalProcedure(name: string): boolean {
    return EXTERNAL_PROCEDURES.some((entry) => name === entry || name.startsWith(`${entry}.`));
}

/** Same normalisation as oRPC's `standardizeHTTPPath`: one leading slash, no duplicate or trailing slash. */
export function standardizePath(path: string): string {
    return `/${path.replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '')}`;
}

/** Whether `name` is selected by a comma-separated list of router/procedure prefixes (`agentJobs`, `knowledge.docs`). */
export function matchesPrefix(name: string, prefixes: readonly string[] | undefined): boolean {
    if (!prefixes || prefixes.length === 0) return true;
    return prefixes.some((prefix) => name === prefix || name.startsWith(`${prefix}.`));
}

/**
 * Flatten a contract router into procedures. A procedure is any node exposing `~orpc` (`isContractProcedure`); routers are
 * plain nested objects. Router `.prefix()` and `.tag()` are already applied to each procedure's `route.path` by oRPC.
 */
export function walkContract(contract: unknown): SmokeProcedure[] {
    const found: SmokeProcedure[] = [];
    const visit = (node: unknown, trail: string[]): void => {
        if (node === null || (typeof node !== 'object' && typeof node !== 'function')) return;
        if (isContractProcedure(node)) {
            const def = (node as unknown as { '~orpc': { route: Record<string, unknown>; inputSchema?: unknown; outputSchema?: unknown } })['~orpc'];
            const route = def.route ?? {};
            const spec = route.spec as Record<string, unknown> | undefined;
            const name = trail.join('.');
            found.push({
                name,
                method: String(route.method ?? 'POST').toUpperCase(),
                path: standardizePath(typeof route.path === 'string' ? route.path : `/${trail.join('/')}`),
                inputSchema: def.inputSchema as SmokeSchema | undefined,
                outputSchema: def.outputSchema as SmokeSchema | undefined,
                smokeSafe: route['x-smoke-safe'] === true || spec?.['x-smoke-safe'] === true,
                external: isExternalProcedure(name),
            });
            return;
        }
        for (const key of Object.keys(node as object)) visit((node as Record<string, unknown>)[key], [...trail, key]);
    };
    visit(contract, []);
    return found;
}

/** Called by default: read-only GET procedures, plus anything the contract explicitly hints as smoke-safe. */
export function isSafeToCall(procedure: SmokeProcedure): boolean {
    return procedure.method === 'GET' || procedure.smokeSafe;
}
