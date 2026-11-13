import { z } from 'zod';

/**
 * The agent holds no credentials and cannot read other tickets itself, so asking for more context is a fenced block in
 * its answer (works with every provider, like `agent-access`). The controller treats it as untrusted: it decides what
 * may be shown, adds it to the instructions and runs the task again.
 *
 *     ```agent-context
 *     {"requests":[{"kind":"ticket","ref":"jira:PORTAL-12","reason":"the ticket refers to it"}]}
 *     ```
 */
export const CONTEXT_KINDS = ['ticket', 'parent', 'similar', 'project', 'memory', 'activity', 'environments'] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];
export const MAX_CONTEXT_REQUESTS = 5;

export interface ContextRequest {
    kind: ContextKind;
    ref?: string;
    reason: string;
}

const requestSchema = z.object({
    kind: z.enum(CONTEXT_KINDS),
    ref: z.string().trim().max(200).optional(),
    reason: z.string().trim().max(500).default(''),
});

const FENCE = /```agent-context[ \t]*\r?\n([\s\S]*?)```/g;

export function parseContextRequests(output: string | null | undefined): { requests: ContextRequest[]; problems: string[] } {
    const problems: string[] = [];
    const seen = new Set<string>();
    const requests: ContextRequest[] = [];
    if (!output) return { requests, problems };
    for (const match of output.matchAll(FENCE)) {
        let json: unknown;
        try {
            json = JSON.parse(match[1]);
        } catch {
            problems.push('agent-context block is not valid JSON');
            continue;
        }
        const list = (json as { requests?: unknown })?.requests;
        if (!Array.isArray(list)) {
            problems.push('agent-context block has no "requests" list');
            continue;
        }
        for (const [index, raw] of list.entries()) {
            const parsed = requestSchema.safeParse(raw);
            if (!parsed.success) {
                problems.push(`context request #${index + 1} is invalid: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
                continue;
            }
            if (parsed.data.kind === 'ticket' && !parsed.data.ref) {
                problems.push(`context request #${index + 1}: a ticket needs its reference`);
                continue;
            }
            const id = `${parsed.data.kind}:${(parsed.data.ref ?? '').toLowerCase()}`;
            if (seen.has(id)) continue;
            seen.add(id);
            requests.push({ kind: parsed.data.kind, ...(parsed.data.ref ? { ref: parsed.data.ref } : {}), reason: parsed.data.reason });
        }
    }
    if (requests.length > MAX_CONTEXT_REQUESTS) problems.push(`only the first ${MAX_CONTEXT_REQUESTS} context requests are considered`);
    return { requests: requests.slice(0, MAX_CONTEXT_REQUESTS), problems };
}

export function stripContextBlocks(output: string): string {
    return output.replace(FENCE, '').trim();
}

export interface TicketRef {
    platform: string;
    scope: string;
    number: number;
}

/**
 * A ticket as people write it: `PORTAL-12` (Jira style), `acme/app#7` (GitHub, GitLab), with an optional platform in
 * front (`jira:PORTAL-12`, `github:acme/app#7`). Without a platform the job's own is meant.
 */
export function parseTicketRef(ref: string, defaultPlatform: string): TicketRef | null {
    let platform = defaultPlatform;
    let rest = ref.trim();
    const prefixed = /^([a-z][a-z0-9-]*):(.+)$/.exec(rest);
    if (prefixed) {
        platform = prefixed[1];
        rest = prefixed[2].trim();
    }
    const key = /^([A-Za-z][A-Za-z0-9_]*)-(\d{1,9})$/.exec(rest);
    if (key) return { platform, scope: key[1].toUpperCase(), number: Number(key[2]) };
    const repo = /^((?!\.+(?:\/|$))[A-Za-z0-9_.-]+(?:\/(?!\.+(?:\/|$))[A-Za-z0-9_.-]+)+)#(\d{1,9})$/.exec(rest);
    if (repo) return { platform, scope: repo[1], number: Number(repo[2]) };
    return null;
}

/** The ticket key a parent/epic reference stands for, in the job's own platform. */
export const parentRef = (key: string | null | undefined, platform: string): TicketRef | null => (key ? parseTicketRef(key, platform) : null);
