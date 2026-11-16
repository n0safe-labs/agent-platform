import { READ_ONLY_ROLES } from './access';
import type { McpTool } from './mcp-dispatch';

/**
 * What the platform MCP server offers every provider besides plugin tools: knowledge that writes, memory, environments and
 * the tickets of the job's platform. Pure: which tools a job gets, and how they are described, is decided here.
 *
 * Sensitivity: `free` tools run at once; `approval` tools run only with a grant of kind `action` (tool + target) a person gave,
 * and otherwise answer `needs_approval` telling the model to ask with `request_capability`.
 */
export type Sensitivity = 'free' | 'approval' | 'sometimes';

export interface ToolSpec extends McpTool {
    /** `sometimes`: free for the job's own things, approval elsewhere (see the description). */
    sensitivity: Sensitivity;
    /** Changes something. Read-only roles never get these. */
    write: boolean;
    /** Needs the job's platform to provide a source of work. */
    needsTickets?: boolean;
    /** Needs follow-up comments not to be muted on the project. */
    needsComments?: boolean;
}

export interface ToolboxContext {
    role: string;
    /** The policy's follow-up level; `off` mutes comments. */
    followUp?: 'off' | 'status' | 'detailed';
    /** Whether the job's platform provides a work source (tickets). Default true. */
    tickets?: boolean;
}

/** Read-only in code and tickets, but their findings belong in Project notes: these roles may write knowledge. */
export const KNOWLEDGE_WRITING_ROLES: readonly string[] = ['investigator', 'issue_triage'];

const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra });
const NEEDS_APPROVAL = 'Needs a person\'s approval: if it answers needs_approval, stop and end your turn with request_capability of kind action, naming this tool and the target it gave.';

export const PLATFORM_TOOLS: readonly ToolSpec[] = [
    {
        name: 'knowledge_list',
        description: 'List the knowledge sources this project can read (including "Project notes", which you can write to, and "Team knowledge") with their most recent pages. Use it before writing, to find the page to append to.',
        inputSchema: { type: 'object', properties: { source: str('Only this source (name or id)') }, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'knowledge_write',
        description:
            'Write a page of notes for later runs and for the team: findings, runbooks, how a part works. Writes to the project\'s "Project notes" by default. mode create makes a new page; append adds to a page; replace rewrites a page, but only one you wrote in this job. ' +
            'Appending to a page someone else wrote adds a separate "Agent note" section. At most 10 writes per job, body up to 20000 characters, title up to 120. ' +
            `Writing to the organisation's "Team knowledge" (source "team") or any other source is sensitive. ${NEEDS_APPROVAL}`,
        inputSchema: {
            type: 'object',
            properties: {
                title: str('Page title (required to create)', { maxLength: 120 }),
                body: str('Markdown text', { maxLength: 20000 }),
                mode: { type: 'string', enum: ['create', 'append', 'replace'] },
                page: str('Existing page: its title or id (append, replace)'),
                source: str('"project" (default), "team", or another source name or id'),
            },
            required: ['body', 'mode'],
            additionalProperties: false,
        },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'memory_search',
        description: 'Search what earlier runs learned (conventions, decisions, pitfalls, how-tos) for this project and repository. Use it at the start of a task and when something looks like a known trap.',
        inputSchema: { type: 'object', properties: { query: str('What to look for') }, required: ['query'], additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'memory_save',
        description: 'Remember something short and durable for future runs (a convention, a decision and why, a trap, a how-to). Not for progress notes. At most 5 per job; near-duplicates are merged.',
        inputSchema: {
            type: 'object',
            properties: {
                kind: { type: 'string', enum: ['fact', 'decision', 'convention', 'pitfall', 'howto'] },
                title: str('Short title', { maxLength: 120 }),
                body: str('What to remember (up to 1500 characters)', { maxLength: 1500 }),
                scope: { type: 'string', enum: ['project', 'repository'], description: 'project (default) or this repository only' },
                tags: { type: 'array', items: { type: 'string' }, maxItems: 6 },
            },
            required: ['title', 'body'],
            additionalProperties: false,
        },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'environments_list',
        description: 'List the environments (staging, preview, local...) registered for this project and organisation, with their addresses and whether writes are allowed.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'environment_note',
        description: 'Record an environment you found or reached while working. It is stored as proposed: a person confirms it. At most 5 per job; never overrides a confirmed entry.',
        inputSchema: {
            type: 'object',
            properties: { name: str('Short lowercase name (staging)'), baseUrl: str('http(s) address, no credentials'), kind: str('production, staging, preview, local or another short label'), notes: str('How you reached it, quirks'), verified: { type: 'boolean', description: 'You reached it successfully just now' } },
            required: ['name', 'baseUrl'],
            additionalProperties: false,
        },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'tickets_search',
        description: 'Search tickets of this project (or of another project a platform link lets you read) for related or duplicate work. Returns references, titles and labels.',
        inputSchema: { type: 'object', properties: { query: str('Words describing the work'), scope: str('"project" (default) or platform:scope of a reachable project, as links_list shows') }, required: ['query'], additionalProperties: false },
        sensitivity: 'free',
        write: false,
        needsTickets: true,
    },
    {
        name: 'ticket_get',
        description: 'Read one ticket: title, labels and description. ref looks like PROJ-12 or owner/name#7, optionally prefixed with the platform (github:acme/app#7). Tickets outside this project need a platform link.',
        inputSchema: { type: 'object', properties: { ref: str('Ticket reference') }, required: ['ref'], additionalProperties: false },
        sensitivity: 'free',
        write: false,
        needsTickets: true,
    },
    {
        name: 'ticket_comment',
        description:
            'Post a comment on the ticket this job is about (omit ref), as the bot: a plan, a finding, a hand-off. At most 5 per job; muted when the project muted follow-ups. ' +
            `Commenting on any OTHER ticket (set ref) is sensitive. ${NEEDS_APPROVAL}`,
        inputSchema: { type: 'object', properties: { body: str('Markdown comment', { maxLength: 4000 }), ref: str('Another ticket (sensitive); omit for this job\'s own'), title: str('Optional bold heading', { maxLength: 120 }) }, required: ['body'], additionalProperties: false },
        sensitivity: 'sometimes',
        write: true,
        needsTickets: true,
        needsComments: true,
    },
    {
        name: 'ticket_create',
        description: `Open a new ticket (a follow-up, a bug you found but will not fix). Sensitive. ${NEEDS_APPROVAL}`,
        inputSchema: { type: 'object', properties: { title: str('Ticket title', { maxLength: 200 }), body: str('Description', { maxLength: 8000 }), scope: str('Where: platform:scope as links_list shows; default is this project') }, required: ['title', 'body'], additionalProperties: false },
        sensitivity: 'approval',
        write: true,
        needsTickets: true,
    },
    {
        name: 'links_list',
        description: 'List what this project can reach through platform links (other projects and repositories, and what is allowed on each).',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'jobs_list',
        description: 'List recent agent jobs of this project, newest first, with id, state, role, title and age. Narrow it with state, repository or role. Use it to see what is queued, running or failing before acting on one.',
        inputSchema: {
            type: 'object',
            properties: {
                state: str('Only this state (QUEUED, RUNNING, SUCCEEDED, FAILED, CANCELLED, TIMED_OUT...)'),
                repository: str('Only jobs on this repository'),
                role: str('Only this role (issue_solver, code_reviewer, investigator...)'),
                limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum rows (default 15)' },
            },
            additionalProperties: false,
        },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'job_get',
        description: 'Read one job: state, role, failure, result summary, branch and pull request, parent and pause state. Use it before retrying, steering or telling a person what happened.',
        inputSchema: { type: 'object', properties: { job: str('Job id') }, required: ['job'], additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'job_children',
        description: 'List the sub-agents a job started, with state, role and title. Omit the job to list the children of this job.',
        inputSchema: { type: 'object', properties: { job: str('Job id; omit for this job') }, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'job_retry',
        description: 'Retry a finished job as a new run, optionally with a note saying what to do differently. Use it instead of asking a person to press retry.',
        inputSchema: { type: 'object', properties: { job: str('Finished job id'), note: str('What to do differently', { maxLength: 2000 }) }, required: ['job'], additionalProperties: false },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'job_cancel',
        description: `Cancel a queued or running job, with a reason it records. Destructive: it stops work in flight. ${NEEDS_APPROVAL}`,
        inputSchema: { type: 'object', properties: { job: str('Job id'), reason: str('Why', { maxLength: 300 }) }, required: ['job'], additionalProperties: false },
        sensitivity: 'approval',
        write: true,
    },
    {
        name: 'job_pause',
        description: 'Pause a job: a queued job stops being claimed, a running one stops before its next tool call and keeps its container.',
        inputSchema: { type: 'object', properties: { job: str('Job id'), reason: str('Why', { maxLength: 300 }) }, required: ['job'], additionalProperties: false },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'job_resume',
        description: 'Resume a paused job so it continues where it stopped.',
        inputSchema: { type: 'object', properties: { job: str('Job id') }, required: ['job'], additionalProperties: false },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'job_steer',
        description: `Send a running job a coordination note, question or warning it reads on its next poll. Steering someone else's work is sensitive. ${NEEDS_APPROVAL}`,
        inputSchema: {
            type: 'object',
            properties: { job: str('Job id'), text: str('What to tell the agent', { maxLength: 2000 }), kind: { type: 'string', enum: ['note', 'question', 'warning'] } },
            required: ['job', 'text'],
            additionalProperties: false,
        },
        sensitivity: 'approval',
        write: true,
    },
    {
        name: 'job_priority',
        description: 'Set a job\'s scheduling priority: higher is claimed first, ties run oldest first.',
        inputSchema: { type: 'object', properties: { job: str('Job id'), priority: { type: 'integer', minimum: -100, maximum: 100 } }, required: ['job', 'priority'], additionalProperties: false },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'workflows_list',
        description: 'List the workflow definitions and recent workflow runs of this project, with status and step progress.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'workflow_get',
        description: 'Read one workflow run: status, every step with its state, pending approvals and the failure. Use it before ticking or deciding a gate.',
        inputSchema: { type: 'object', properties: { run: str('Workflow run id') }, required: ['run'], additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'workflow_start',
        description: 'Start a workflow of this project by its key (latest version unless you give one) with its inputs. It runs as ordinary agent jobs of this project.',
        inputSchema: {
            type: 'object',
            properties: { key: str('Workflow key'), version: { type: 'integer', minimum: 1 }, inputs: { type: 'object', description: 'Workflow inputs, as the definition expects' } },
            required: ['key'],
            additionalProperties: false,
        },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'workflow_tick',
        description: 'Advance a workflow run now: refresh its child jobs and start what became ready, instead of waiting for the ticker.',
        inputSchema: { type: 'object', properties: { run: str('Workflow run id') }, required: ['run'], additionalProperties: false },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'workflow_decide',
        description: `Approve or reject a step of a workflow run that is waiting for a person. This is the decision itself, so it is sensitive. ${NEEDS_APPROVAL}`,
        inputSchema: {
            type: 'object',
            properties: { run: str('Workflow run id'), step: str('Step id waiting for approval'), decision: { type: 'string', enum: ['approve', 'reject'] }, comment: str('Why', { maxLength: 1000 }) },
            required: ['run', 'step', 'decision'],
            additionalProperties: false,
        },
        sensitivity: 'approval',
        write: true,
    },
    {
        name: 'schedules_list',
        description: 'List this project\'s schedules (recurring reviews, tests, investigations) with cron, mode, enabled and next run.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'schedule_run',
        description: 'Run one of this project\'s schedules now: it starts the review, test or investigation job the schedule describes.',
        inputSchema: { type: 'object', properties: { schedule: str('Schedule id') }, required: ['schedule'], additionalProperties: false },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'playbooks_list',
        description: 'List the runnable playbooks of this project (onboarding, security review, bug investigation, flaky tests…) with their id, slug, mode and description. Use it to pick one before starting work with playbook_run.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'playbook_run',
        description: 'Run one playbook by id with its variables (for example repository/notes). It starts an ordinary agent job of this project; the job reads the repository and publishes its finding. Only playbooks of this project and this repository. Use learn_repository for the one-click onboarding shortcut.',
        inputSchema: {
            type: 'object',
            properties: { playbook: str('Playbook id'), variables: { type: 'object', description: 'Playbook variables as strings (repository, notes…)' } },
            required: ['playbook'],
            additionalProperties: false,
        },
        sensitivity: 'sometimes',
        write: false,
    },
    {
        name: 'learn_repository',
        description: 'One-click: turn this repository into durable project knowledge. Starts the onboarding playbook for this repository; it writes a Repository profile page and saves repository-scoped memories (commands, layout, conventions, pitfalls).',
        inputSchema: { type: 'object', properties: { notes: str('Optional focus, e.g. how releases are cut') }, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'actions_list',
        description: 'List the contextual actions this project and repository can run (learn, refresh knowledge, security review, tests, triage, retries), with why any is unavailable. Use it before action_run.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'action_run',
        description:
            'Run one action from actions_list for this job\'s own project and repository. It starts an ordinary agent job (or retries failed jobs); it never reaches another project. ' +
            `Actions that write project knowledge or retry work need a person's approval. ${NEEDS_APPROVAL}`,
        inputSchema: {
            type: 'object',
            properties: { action: str('Action id from actions_list'), variables: { type: 'object', description: 'Optional action variables (pullRequest, focus, notes…)' } },
            required: ['action'],
            additionalProperties: false,
        },
        sensitivity: 'sometimes',
        write: true,
    },
    {
        name: 'delivery_status',
        description: 'Read this repository\'s delivery summaries: release readiness, security fixes, pull-request previews and changesets, with the job behind each.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
    {
        name: 'security_fix_create',
        description: `Start a fix job for a security alert of this repository: the same alert maps to one job. Sensitive. ${NEEDS_APPROVAL}`,
        inputSchema: {
            type: 'object',
            properties: { source: { type: 'string', enum: ['dependabot', 'code_scanning', 'secret_scanning'] }, alert: { type: 'integer', minimum: 1, description: 'Alert number' } },
            required: ['source', 'alert'],
            additionalProperties: false,
        },
        sensitivity: 'approval',
        write: true,
    },
    {
        name: 'capabilities_list',
        description: 'List exactly the platform tools available to this job, with one line on how to use each. Use it when you are unsure what you can do here.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        sensitivity: 'free',
        write: false,
    },
];

/** The operations toolkit: everything that runs the platform itself rather than a single change. */
export const OPERATIONS_TOOLS: readonly string[] = [
    'jobs_list', 'job_get', 'job_children', 'job_retry', 'job_cancel', 'job_pause', 'job_resume', 'job_steer', 'job_priority',
    'workflows_list', 'workflow_get', 'workflow_start', 'workflow_tick', 'workflow_decide',
    'schedules_list', 'schedule_run', 'playbooks_list', 'playbook_run', 'learn_repository', 'actions_list', 'action_run', 'delivery_status', 'security_fix_create', 'capabilities_list',
];

export const toolSpec = (name: string): ToolSpec | undefined => PLATFORM_TOOLS.find((tool) => tool.name === name);

/** The first sentence of a tool's description: its one-line instruction. */
export function toolInstruction(spec: ToolSpec): string {
    const [first] = spec.description.split(/(?<=[.!?])\s/);
    return first?.trim() || spec.description;
}

/** The operation tools this job is offered, each with its one-line instruction. */
export function capabilityLines(ctx: ToolboxContext): string[] {
    return toolboxFor(ctx)
        .filter((spec) => OPERATIONS_TOOLS.includes(spec.name))
        .map((spec) => `- \`${spec.name}\`: ${toolInstruction(spec)}`);
}

/** What `capabilities_list` answers: the exact tools, and the rule not to send a person to the dashboard. */
export function describeCapabilities(ctx: ToolboxContext): string {
    const tools = toolboxFor(ctx);
    const ops = capabilityLines(ctx);
    const other = tools.filter((spec) => !OPERATIONS_TOOLS.includes(spec.name)).map((spec) => `- \`${spec.name}\`: ${toolInstruction(spec)}`);
    const lines = ['Platform tools available to this job (MCP server "platform"). Use them directly; do not ask a person to open the dashboard for these.', ''];
    if (ops.length) lines.push('Operating the platform:', ...ops, '');
    if (other.length) lines.push('Working with knowledge, memory, environments and tickets:', ...other, '');
    const sensitive = tools.filter((spec) => spec.sensitivity !== 'free');
    if (sensitive.length) lines.push('These need a person\'s approval first: ' + sensitive.map((spec) => `\`${spec.name}\``).join(', ') + '. If one answers `needs_approval`, stop and end your turn with `request_capability` of kind `action`.');
    if (READ_ONLY_ROLES.includes(ctx.role)) lines.push('This role is read-only in code and tickets: the list above already excludes the tools that change them.');
    return lines.join('\n');
}

/** Whether a job may use (and is offered) a tool. Read-only roles never get tools that write. */
export function toolAllowed(spec: ToolSpec, ctx: ToolboxContext): boolean {
    if (spec.write && READ_ONLY_ROLES.includes(ctx.role) && !(spec.name === 'knowledge_write' && KNOWLEDGE_WRITING_ROLES.includes(ctx.role))) return false;
    if (spec.needsTickets && ctx.tickets === false) return false;
    if (spec.needsComments && (ctx.followUp ?? 'status') === 'off') return false;
    return true;
}

/** The tools of this toolbox a job is offered, as MCP tool definitions. */
export function toolboxFor(ctx: ToolboxContext): ToolSpec[] {
    return PLATFORM_TOOLS.filter((spec) => toolAllowed(spec, ctx));
}

export const toMcpTool = ({ name, description, inputSchema }: ToolSpec): McpTool => ({ name, description, inputSchema });

/** The follow-up level frozen on a job's policy snapshot. */
export function followUpOf(job: { policySnapshot?: Record<string, unknown> | null }): 'off' | 'status' | 'detailed' {
    const value = job.policySnapshot?.followUp;
    return value === 'off' || value === 'detailed' || value === 'status' ? value : 'status';
}

/** A short markdown summary of what a job can do through the platform, for its prompt. */
export function describeToolbox(job: { role: string; policySnapshot?: Record<string, unknown> | null; tickets?: boolean }): string {
    const ctx: ToolboxContext = { role: job.role, followUp: followUpOf(job), ...(job.tickets === false ? { tickets: false } : {}) };
    const tools = toolboxFor(ctx);
    const has = (name: string) => tools.some((tool) => tool.name === name);
    const lines = ['### Platform tools (MCP server "platform")', 'Ready to use without any setup:'];
    if (has('knowledge_list')) lines.push('- Knowledge: `knowledge_search`/`knowledge_read` to look things up; `knowledge_list` to see sources' + (has('knowledge_write') ? '; `knowledge_write` to leave notes in this project\'s "Project notes" (create, append, or replace your own pages).' : '.'));
    if (has('memory_search')) lines.push('- Memory: `memory_search` what earlier runs learned; `memory_save` a durable convention, decision or trap.');
    if (has('environments_list')) lines.push('- Environments: `environments_list` what is registered; `environment_note` to record one you reach.');
    if (has('ticket_get')) lines.push('- Tickets: `tickets_search`, `ticket_get`, `links_list`' + (has('ticket_comment') ? '; `ticket_comment` on this job\'s own ticket.' : '.'));
    const sensitive = tools.filter((tool) => tool.sensitivity !== 'free');
    if (sensitive.length) {
        lines.push(
            '',
            'Sensitive actions need a person\'s approval first: ' + sensitive.map((tool) => (tool.sensitivity === 'approval' ? `\`${tool.name}\`` : `\`${tool.name}\` (outside the defaults: ${tool.name === 'knowledge_write' ? 'team or other sources' : tool.name === 'ticket_comment' ? 'other tickets' : tool.name === 'action_run' ? 'actions that write knowledge or retry work' : 'another job or project'})`)).join(', ') + '.',
            'When one answers `needs_approval`, stop and end your turn with `request_capability` of kind `action` (tool and target as given); after the decision the same call works.',
        );
    }
    const operations = capabilityLines(ctx);
    if (operations.length) {
        lines.push(
            '',
            '### You can operate this platform',
            '',
            'These tools run the platform itself. Prefer them over telling a person to use the dashboard: the dashboard is only for the decisions you cannot make yourself, and those tools answer `needs_approval` instead of acting.',
            '',
            ...operations,
        );
    }
    if (READ_ONLY_ROLES.includes(job.role)) {
        lines.push('', has('knowledge_write')
            ? 'This role is read-only in code and tickets. `knowledge_write` is limited to this project\'s "Project notes"; nothing in the repository is changed.'
            : 'This role is read-only: tools that write are not offered.');
    }
    return lines.join('\n');
}
