import { z } from 'zod';
import { CAPABILITY_LIMITS, CAPABILITY_KINDS, MAX_CAPABILITY_REQUESTS_PER_RUN, type CapabilityKind } from '@agent-platform/api-contracts';

/**
 * What an agent can ask for to finish its work, as a fenced block at the end of its answer (works with every provider, like
 * `agent-access`). The controller treats it as untrusted: it validates and clamps every number, decides (a person, or a rule the
 * operator set), and runs the job again with what was granted.
 *
 *     ```agent-capability
 *     {"requests":[{"kind":"web_host","hosts":["pypi.org"],"reason":"to read the package docs"}]}
 *     ```
 */
export interface CapabilityPayload {
    hosts?: string[];
    steps?: number;
    minutes?: number;
    name?: string;
    server?: string;
    action?: string;
    risk?: string;
    memoryMb?: number;
    cpus?: number;
    /** `action`: a platform tool and what it is aimed at (`*` = anywhere). */
    tool?: string;
    target?: string;
}

export interface CapabilityAsk {
    kind: CapabilityKind;
    payload: CapabilityPayload;
    reason: string;
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const reason = z.string().trim().max(300).default('');
const int = (max: number) => z.coerce.number().int().min(1).max(max).optional();

const askSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('web_host'), hosts: z.array(z.string().trim().toLowerCase().regex(HOST, 'not a public hostname')).min(1).max(CAPABILITY_LIMITS.maxHosts), reason }),
    z.object({ kind: z.literal('budget'), steps: int(CAPABILITY_LIMITS.maxSteps), minutes: int(CAPABILITY_LIMITS.maxMinutes), reason }).refine((v) => v.steps || v.minutes, 'ask for steps or minutes'),
    z.object({ kind: z.literal('secret'), name: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'not a credential name'), reason }),
    z.object({ kind: z.literal('tool'), server: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, 'not a server name'), reason }),
    z.object({ kind: z.literal('approval'), action: z.string().trim().min(3).max(300), risk: z.string().trim().max(300).default(''), reason }),
    z.object({ kind: z.literal('action'), tool: z.string().trim().regex(/^[a-z][a-z0-9_]{1,63}$/, 'not a platform tool name'), target: z.string().trim().max(200).optional(), reason }),
    z.object({ kind: z.literal('resources'), memoryMb: int(CAPABILITY_LIMITS.maxMemoryMb), cpus: int(CAPABILITY_LIMITS.maxCpus), reason }).refine((v) => v.memoryMb || v.cpus, 'ask for memory or CPUs'),
]);

const FENCE = /```agent-capability[ \t]*\r?\n([\s\S]*?)```/g;

export function parseCapabilityRequests(output: string | null | undefined): { requests: CapabilityAsk[]; problems: string[] } {
    const requests: CapabilityAsk[] = [];
    const problems: string[] = [];
    if (!output) return { requests, problems };
    for (const match of output.matchAll(FENCE)) {
        let json: unknown;
        try {
            json = JSON.parse(match[1]);
        } catch {
            problems.push('agent-capability block is not valid JSON');
            continue;
        }
        const list = (json as { requests?: unknown })?.requests;
        if (!Array.isArray(list)) {
            problems.push('agent-capability block has no "requests" list');
            continue;
        }
        for (const [index, raw] of list.entries()) {
            const parsed = askSchema.safeParse(raw);
            if (!parsed.success) {
                problems.push(`request #${index + 1} is invalid: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
                continue;
            }
            const { kind, reason: why, ...payload } = parsed.data as { kind: CapabilityKind; reason: string } & CapabilityPayload;
            requests.push({ kind, payload, reason: why });
        }
    }
    if (requests.length > MAX_CAPABILITY_REQUESTS_PER_RUN) problems.push(`only the first ${MAX_CAPABILITY_REQUESTS_PER_RUN} requests are considered`);
    return { requests: requests.slice(0, MAX_CAPABILITY_REQUESTS_PER_RUN), problems };
}

export function stripCapabilityBlocks(output: string): string {
    return output.replace(/```agent-capability[ \t]*\r?\n[\s\S]*?```/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** One line, for events, comments and the continuation note. */
export function describeCapability(kind: CapabilityKind | string, payload: CapabilityPayload): string {
    switch (kind) {
        case 'web_host':
            return `read ${(payload.hosts ?? []).join(', ')}`;
        case 'budget':
            return `more room to work: ${[payload.steps ? `${payload.steps} more steps` : '', payload.minutes ? `${payload.minutes} more minutes` : ''].filter(Boolean).join(' and ')}`;
        case 'secret':
            return `the credential ${payload.name}`;
        case 'tool':
            return `the tool server ${payload.server}`;
        case 'approval':
            return `approval to: ${payload.action}${payload.risk ? ` (risk: ${payload.risk})` : ''}`;
        case 'action':
            return `permission to use ${payload.tool}${payload.target ? ` on ${payload.target}` : ''}`;
        case 'resources':
            return `a bigger worker: ${[payload.memoryMb ? `${payload.memoryMb} MB` : '', payload.cpus ? `${payload.cpus} CPUs` : ''].filter(Boolean).join(', ')}`;
        default:
            return String(kind);
    }
}

// ---------------------------------------------------------------- rules
export interface AutoContext {
    /** Kinds an operator rule may approve without a person. */
    autoKinds: ReadonlySet<string>;
    /** Credentials an operator made requestable. */
    secrets: readonly string[];
    /** MCP servers that exist but are not on by default. */
    tools: readonly string[];
    /** Nobody is available: anything that would need a person is refused. */
    autonomous: boolean;
}

export type Verdict = { decision: 'approve' | 'deny' | 'ask'; reason: string };

/** The hard ceilings of a rule: a person may grant more, a rule never does. */
export const AUTO_LIMITS = { steps: 100, minutes: 60, memoryMb: 4096, cpus: 2 } as const;

const PRIVATE_NAME = /(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/;

export function judge(ask: CapabilityAsk, context: AutoContext): Verdict {
    const needsPerson = (why: string): Verdict => (context.autonomous ? { decision: 'deny', reason: `${why}; nobody can approve it during this run` } : { decision: 'ask', reason: why });
    const auto = context.autoKinds.has(ask.kind);
    switch (ask.kind) {
        case 'web_host': {
            const hosts = ask.payload.hosts ?? [];
            if (hosts.some((host) => PRIVATE_NAME.test(host))) return { decision: 'deny', reason: 'private and local names are never granted' };
            return auto ? { decision: 'approve', reason: 'allowed by rule' } : needsPerson('web access needs approval');
        }
        case 'budget':
            if (auto && (ask.payload.steps ?? 0) <= AUTO_LIMITS.steps && (ask.payload.minutes ?? 0) <= AUTO_LIMITS.minutes) return { decision: 'approve', reason: 'within the automatic limits' };
            return needsPerson('more than the automatic limits');
        case 'secret':
            if (!context.secrets.includes(ask.payload.name ?? '')) return { decision: 'deny', reason: `${ask.payload.name} is not a credential an operator made requestable` };
            return auto ? { decision: 'approve', reason: 'allowed by rule' } : needsPerson('a credential always needs a person');
        case 'tool':
            if (!context.tools.includes(ask.payload.server ?? '')) return { decision: 'deny', reason: `${ask.payload.server} is not a tool server that can be requested` };
            return auto ? { decision: 'approve', reason: 'allowed by rule' } : needsPerson('a tool server needs approval');
        case 'resources':
            if (auto && (ask.payload.memoryMb ?? 0) <= AUTO_LIMITS.memoryMb && (ask.payload.cpus ?? 0) <= AUTO_LIMITS.cpus) return { decision: 'approve', reason: 'within the automatic limits' };
            return needsPerson('a bigger worker needs approval');
        case 'action':
            // Opening tickets, writing to shared knowledge, commenting elsewhere: always a person, never a rule.
            return needsPerson(`using ${ask.payload.tool ?? 'a sensitive tool'} needs a person's approval`);
        default:
            // An approval is by definition a person's: no rule answers "may I delete this?".
            return needsPerson('a risky action needs a person');
    }
}

export const parseKinds = (value: string): Set<string> => new Set(value.split(',').map((kind) => kind.trim()).filter((kind) => (CAPABILITY_KINDS as readonly string[]).includes(kind) && kind !== 'approval' && kind !== 'secret' && kind !== 'tool' && kind !== 'action'));

// ---------------------------------------------------------------- what grants add up to
export interface GrantLike {
    kind: string;
    payload: CapabilityPayload | Record<string, unknown>;
    expiresAt: Date | null;
}

export interface Effective {
    hosts: string[];
    steps: number;
    minutes: number;
    secrets: string[];
    tools: string[];
    memoryMb: number;
    cpus: number;
    /** Approvals the person already gave for this job: spelled out so the agent does not ask again. */
    approvals: string[];
    /** Sensitive platform tools a person approved, and for which target (`*` = any). */
    actions: Array<{ tool: string; target: string }>;
}

export const NO_GRANTS: Effective = { hosts: [], steps: 0, minutes: 0, secrets: [], tools: [], memoryMb: 0, cpus: 0, approvals: [], actions: [] };

/** How a target is compared: trimmed and case-insensitive. A grant without a target covers any. */
export const normalizeTarget = (target: string | undefined | null): string => (target ?? '').trim().toLowerCase() || '*';

/** Whether an approved action covers this tool call: the same tool, and a target that is `*` or equal. Pure. */
export function actionGranted(actions: readonly { tool: string; target: string }[], tool: string, target?: string): boolean {
    const wanted = normalizeTarget(target);
    return actions.some((action) => action.tool === tool && (normalizeTarget(action.target) === '*' || normalizeTarget(action.target) === wanted));
}

export function effectiveFrom(grants: readonly GrantLike[], now = new Date()): Effective {
    const out: Effective = { hosts: [], steps: 0, minutes: 0, secrets: [], tools: [], memoryMb: 0, cpus: 0, approvals: [], actions: [] };
    for (const grant of grants) {
        if (grant.expiresAt && grant.expiresAt <= now) continue;
        const p = grant.payload as CapabilityPayload;
        if (grant.kind === 'web_host') out.hosts.push(...(p.hosts ?? []));
        else if (grant.kind === 'budget') {
            out.steps += p.steps ?? 0;
            out.minutes += p.minutes ?? 0;
        } else if (grant.kind === 'secret' && p.name) out.secrets.push(p.name);
        else if (grant.kind === 'tool' && p.server) out.tools.push(p.server);
        else if (grant.kind === 'resources') {
            out.memoryMb = Math.max(out.memoryMb, p.memoryMb ?? 0);
            out.cpus = Math.max(out.cpus, p.cpus ?? 0);
        } else if (grant.kind === 'approval' && p.action) out.approvals.push(p.action);
        else if (grant.kind === 'action' && p.tool) out.actions.push({ tool: p.tool, target: normalizeTarget(p.target) });
    }
    out.hosts = [...new Set(out.hosts)].slice(0, 30);
    out.secrets = [...new Set(out.secrets)];
    out.tools = [...new Set(out.tools)];
    out.actions = [...new Map(out.actions.map((action) => [`${action.tool}\u0000${action.target}`, action])).values()].slice(0, 50);
    // Totals never exceed the ceilings, however many grants pile up.
    out.steps = Math.min(out.steps, CAPABILITY_LIMITS.maxSteps * 2);
    out.minutes = Math.min(out.minutes, CAPABILITY_LIMITS.maxMinutes * 2);
    out.memoryMb = Math.min(out.memoryMb, CAPABILITY_LIMITS.maxMemoryMb);
    out.cpus = Math.min(out.cpus, CAPABILITY_LIMITS.maxCpus);
    return out;
}

/** The note the job is run again with: what was granted, what was refused, and what to do about each. */
export function continuationNote(decided: ReadonlyArray<{ kind: string; payload: CapabilityPayload; status: string; reason?: string; note?: string }>): string {
    return [
        'Decisions on what you asked for:',
        '',
        ...decided.map((entry) => `- ${describeCapability(entry.kind, entry.payload)}: ${entry.status === 'approved' ? 'GRANTED' : 'REFUSED'}${entry.note ? ` (${entry.note})` : entry.reason ? ` (${entry.reason})` : ''}`),
        '',
        'Continue the task with what you now have. Do not ask again for anything refused: do the part you can and say plainly in your summary what is left and why.',
    ].join('\n');
}
