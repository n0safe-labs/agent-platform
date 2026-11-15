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
];

export const toolSpec = (name: string): ToolSpec | undefined => PLATFORM_TOOLS.find((tool) => tool.name === name);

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
    const tools = toolboxFor({ role: job.role, followUp: followUpOf(job), ...(job.tickets === false ? { tickets: false } : {}) });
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
            'Sensitive actions need a person\'s approval first: ' + sensitive.map((tool) => (tool.sensitivity === 'approval' ? `\`${tool.name}\`` : `\`${tool.name}\` (outside the defaults: ${tool.name === 'knowledge_write' ? 'team or other sources' : 'other tickets'})`)).join(', ') + '.',
            'When one answers `needs_approval`, stop and end your turn with `request_capability` of kind `action` (tool and target as given); after the decision the same call works.',
        );
    }
    if (READ_ONLY_ROLES.includes(job.role)) {
        lines.push('', has('knowledge_write')
            ? 'This role is read-only in code and tickets. `knowledge_write` is limited to this project\'s "Project notes"; nothing in the repository is changed.'
            : 'This role is read-only: tools that write are not offered.');
    }
    return lines.join('\n');
}
