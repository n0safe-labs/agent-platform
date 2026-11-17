/** Why a tool could run, what it can touch, and how the person allows or refuses it. Pure; no UI. */

export type ToolAccess = 'read' | 'write' | 'admin';

export interface AccessMeta {
    label: string;
    /** One line under the badge in the dashboard. */
    hint: string;
    tone: 'plain' | 'warn' | 'err';
}

export const ACCESS_META: Record<ToolAccess, AccessMeta> = {
    read: { label: 'Read-only', hint: 'Looks things up with the rights you already have.', tone: 'plain' },
    write: { label: 'Starts work', hint: 'Spends an agent run; asks first when it had to infer something.', tone: 'warn' },
    admin: { label: 'Administrators only', hint: 'Changes shared infrastructure or running work.', tone: 'err' },
};

export const permissionLabel = (access: ToolAccess): string => ACCESS_META[access].label;
export const permissionTone = (access: ToolAccess): AccessMeta['tone'] => ACCESS_META[access].tone;

export interface ToolPermission {
    access: ToolAccess;
    /** One line under the step: what kind of access this was. */
    title: string;
    /** Why it was allowed to run. */
    why: string;
    /** Everything it can have looked at or changed. */
    touches: string;
    /** How the person allows this (or why nothing is needed). */
    grant: string;
    /** How the person refuses it. */
    deny: string;
    /** A page that takes a request when the person cannot grant it themselves. */
    requestHref: string | null;
    requestLabel: string | null;
}

const ADMIN_TOOLS = new Set(['cancel_job', 'retry_job', 'message_job', 'save_environment', 'remember']);
const READ_TOOLS = new Set([
    'find_projects',
    'list_environments',
    'get_environment',
    'list_jobs',
    'get_job',
    'get_job_log',
    'search_knowledge',
    'list_pull_requests',
    'get_pull_request',
    'list_commits',
    'list_releases',
    'list_branches',
    'get_checks',
    'list_inbox',
    'platform_stats',
    'list_test_runs',
    'list_knowledge_sources',
    'list_playbooks',
]);

/** Starting work writes nothing itself, but it spends an agent run and changes what runs where. */
const START_TOOLS = new Set(['start_review', 'start_test', 'start_investigation', 'run_playbook', 'propose_action', 'propose_job']);

export function toolAccess(toolName: string | null | undefined): ToolAccess {
    const name = (toolName ?? '').trim();
    if (ADMIN_TOOLS.has(name)) return 'admin';
    if (START_TOOLS.has(name)) return 'write';
    return 'read';
}

/** What the permission popover says for one tool call. */
export function toolPermission(toolName: string | null | undefined, args?: Record<string, unknown>): ToolPermission {
    const name = (toolName ?? '').trim() || 'tool';
    const repository = typeof args?.repository === 'string' ? args.repository : typeof args?.project === 'string' ? args.project : null;
    const scope = repository ? ` in ${repository}` : '';
    switch (name) {
        case 'start_review':
            return {
                access: 'write',
                title: 'Writes work: starts an agent job',
                why: 'It spends a worker run and reads the whole change. The assistant only starts it when you asked; when it had to infer something it asks first.',
                touches: `The pull request, ticket or repository${scope}, read-only; nothing is written to the code.`,
                grant: 'You allowed it by asking. If it shows a proposal instead, confirm on the card.',
                deny: 'Stop it from here (Esc) or cancel the job; a proposal can be cancelled before confirming.',
                requestHref: null,
                requestLabel: null,
            };
        case 'start_test':
            return {
                access: 'write',
                title: 'Writes work: starts a test run',
                why: 'It exercises a running environment, so it spends a worker run. Protected environments are only read.',
                touches: `The environment and the app${scope}; network calls and a browser, no code changes.`,
                grant: 'You allowed it by asking. If it shows a proposal, confirm on the card.',
                deny: 'Stop it from here (Esc) or cancel the job; a proposal can be cancelled before confirming.',
                requestHref: '/environments',
                requestLabel: 'Check the environment',
            };
        case 'start_investigation':
            return {
                access: 'write',
                title: 'Writes work: starts an investigation',
                why: 'It starts an agent job with its own container and budget.',
                touches: `The repository or project${scope}, read-only.`,
                grant: 'You allowed it by asking. If it shows a proposal, confirm on the card.',
                deny: 'Stop it from here (Esc) or cancel the job; a proposal can be cancelled before confirming.',
                requestHref: null,
                requestLabel: null,
            };
        case 'run_playbook':
            return {
                access: 'write',
                title: 'Needs your confirmation: runs a playbook',
                why: 'A playbook can start more than one job.',
                touches: `The playbook and the variables it fills${scope}.`,
                grant: 'Confirm on the proposal card, which lists the variables.',
                deny: 'Cancel the proposal; the playbook does not run.',
                requestHref: null,
                requestLabel: null,
            };
        case 'propose_action':
        case 'propose_job':
            return {
                access: 'write',
                title: 'Approval step: nothing runs until you confirm',
                why: 'The assistant had to infer something, so it asks instead of acting.',
                touches: 'Nothing yet: the exact request is kept with the card.',
                grant: 'Confirm (or edit the job draft, then create it).',
                deny: 'Cancel the card. The request is discarded.',
                requestHref: null,
                requestLabel: null,
            };
        case 'cancel_job':
            return {
                access: 'admin',
                title: 'Administrators only: stops a job',
                why: 'Cancelling changes work other people may rely on.',
                touches: `Job ${typeof args?.id === 'string' ? args.id.slice(0, 8) : ''}: it is stopped and cannot be resumed.`,
                grant: 'An administrator confirms; members can request it.',
                deny: 'Say no, or let the job finish.',
                requestHref: '/requests',
                requestLabel: 'Request a cancellation',
            };
        case 'retry_job':
            return {
                access: 'admin',
                title: 'Administrators only: runs a finished job again',
                why: 'A retry spends another agent run against the same target.',
                touches: 'The target of that job is read again; a new job is queued.',
                grant: 'An administrator confirms; members can request it.',
                deny: 'Say no; the finished job stays as it is.',
                requestHref: '/requests',
                requestLabel: 'Request a retry',
            };
        case 'message_job':
            return {
                access: 'admin',
                title: 'Administrators only: writes to a running agent',
                why: 'The text reaches an agent that is already changing files.',
                touches: 'The running job’s conversation only; no dashboard setting changes.',
                grant: 'An administrator confirms; members can request it.',
                deny: 'Say no; the agent keeps its current instructions.',
                requestHref: '/requests',
                requestLabel: 'Request to message it',
            };
        case 'save_environment':
            return {
                access: 'admin',
                title: 'Administrators only: registers a place software runs',
                why: 'Environments are shared infrastructure; a wrong address misleads every test.',
                touches: `The environment registry${scope}; addresses are stored without credentials.`,
                grant: 'An administrator confirms; members can request an environment.',
                deny: 'Say no; nothing is registered.',
                requestHref: '/requests',
                requestLabel: 'Request an environment',
            };
        case 'remember':
            return {
                access: 'admin',
                title: 'Administrators only: writes to the shared memory',
                why: 'Every agent reads that memory, so a wrong note changes future work.',
                touches: 'The organisation or project memory named on the card; one note.',
                grant: 'An administrator confirms; members can request a note.',
                deny: 'Say no; the memory is unchanged.',
                requestHref: '/requests',
                requestLabel: 'Request a note',
            };
        default:
            return {
                access: READ_TOOLS.has(name) ? 'read' : toolAccess(name),
                title: READ_TOOLS.has(name) ? 'Read-only: no approval needed' : 'Read access within your role',
                why: 'It only looks things up with the rights you already have in the dashboard.',
                touches: 'What this project and your role already allow; nothing is changed.',
                grant: 'Nothing to grant: your sign-in already covers this.',
                deny: 'The result stays in this conversation; delete it with the conversation if you need to.',
                requestHref: null,
                requestLabel: null,
            };
    }
}

/** The assistant's tools, as the permission dashboard lists them before any call has run. */
const ACCESS_ORDER: Record<ToolAccess, number> = { read: 0, write: 1, admin: 2 };

export function assistantToolNames(): Array<{ name: string; access: ToolAccess }> {
    const rows = [
        ...[...READ_TOOLS].map((name) => ({ name, access: 'read' as const })),
        ...[...START_TOOLS].map((name) => ({ name, access: 'write' as const })),
        ...[...ADMIN_TOOLS].map((name) => ({ name, access: 'admin' as const })),
    ];
    return rows.sort((a, b) => ACCESS_ORDER[a.access] - ACCESS_ORDER[b.access] || a.name.localeCompare(b.name));
}

/** One call seen in the thread, enough to explain it without the whole card. */
export interface ObservedToolCall {
    name: string;
    status: 'running' | 'ok' | 'error';
    args: Record<string, unknown>;
    error: string | null;
    card: { type: string; reason?: string } | null;
}

export interface ToolPermissionRow {
    name: string;
    access: ToolAccess;
    label: string;
    /** The role or a policy refused the call: a permission decision, not a runtime failure. */
    blocked: boolean;
    /** The call ran and failed for another reason (a network error, a bad argument); never presented as a policy block. */
    failed: string | null;
    /** Why, in words a person can act on. */
    reason: string | null;
    requestHref: string | null;
    requestLabel: string | null;
    why: string;
}

/**
 * The tools this conversation actually called, deduped, with the reason each is blocked (if it is).
 * An administrator tool is blocked up-front for a member even before anything ran; a refused card explains its own block.
 * A call that errored is reported as a failure, not as a permission decision.
 */
export function permissionRows(calls: ReadonlyArray<ObservedToolCall>, options: { isAdmin: boolean }): ToolPermissionRow[] {
    const byName = new Map<string, ObservedToolCall>();
    for (const call of calls) if (!byName.has(call.name)) byName.set(call.name, call);
    return [...byName.values()]
        .map((call) => {
            const permission = toolPermission(call.name, call.args);
            const reserved = permission.access === 'admin' && !options.isAdmin;
            const refused = call.card?.type === 'refused' ? call.card.reason?.trim() || 'Refused for this role.' : null;
            const failed = refused ? null : call.status === 'error' ? call.error?.trim() || 'The call failed.' : null;
            const reason = refused ?? (reserved ? `Only administrators can use ${call.name}. ${permission.why}` : null);
            const accessShaped = Boolean((failed ?? reason) && /permission|denied|forbidden|administrator|access|refus/i.test(failed ?? reason ?? ''));
            const needsRequest = reserved || accessShaped;
            return {
                name: call.name,
                access: permission.access,
                label: permission.title,
                blocked: Boolean(reason),
                failed,
                reason,
                requestHref: needsRequest ? (permission.requestHref ?? '/requests') : null,
                requestLabel: needsRequest ? (permission.requestLabel ?? 'Request access') : null,
                why: permission.why,
            };
        })
        .sort(
            (a, b) =>
                Number(b.blocked) - Number(a.blocked) ||
                Number(Boolean(b.failed)) - Number(Boolean(a.failed)) ||
                ACCESS_ORDER[a.access] - ACCESS_ORDER[b.access] ||
                a.name.localeCompare(b.name),
        );
}

export interface PermissionCounts {
    read: number;
    write: number;
    admin: number;
    blocked: number;
}

export function permissionCounts(rows: ReadonlyArray<{ access: ToolAccess; blocked?: boolean }>): PermissionCounts {
    const counts: PermissionCounts = { read: 0, write: 0, admin: 0, blocked: 0 };
    for (const row of rows) {
        counts[row.access] += 1;
        if (row.blocked) counts.blocked += 1;
    }
    return counts;
}

/** What a sub-agent may do here; the same for every one, because the job, not the chat, grants its tools. */
export const SUB_AGENT_PERMISSION = {
    title: 'Sub-agents read; they do not start more work',
    body: 'A sub-agent explores the repository or project of this conversation with your rights and answers here. It cannot start reviews, tests or other jobs, change settings, or read another conversation.',
    requestHref: '/requests',
    requestLabel: 'Request repository access',
} as const;
