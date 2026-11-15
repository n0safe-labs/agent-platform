import type { JobEvent, Session, ToolPart, TranscriptItem } from './session';
import { itemText } from './session';
import { describeTool, toolKind, type ToolKind } from './tool-view';

/**
 * Pure helpers behind the job page: what the right rail shows (plan, files, activity), how the transcript is cut into
 * blocks (phase dividers, grouped reads, change rows), what is an error, what matches a search, what the header says.
 * Nothing here touches React or the clock, so all of it is tested.
 */

// ---------------------------------------------------------------- plan

export type PlanItem = { text: string; status: 'pending' | 'in_progress' | 'completed' };
export type Plan = { items: PlanItem[]; done: number; total: number; active: PlanItem | null; toolId: string } | null;

const inputObject = (raw?: string): Record<string, unknown> => {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
};

const allTools = (session: Pick<Session, 'turns'>): ToolPart[] => session.turns.flatMap((turn) => turn.parts.filter((part): part is ToolPart => part.kind === 'tool'));

/** The agent's most recent plan (its last todo_write with at least one entry). */
export function derivePlan(session: Pick<Session, 'turns'>): Plan {
    const tools = allTools(session);
    for (let index = tools.length - 1; index >= 0; index -= 1) {
        const tool = tools[index];
        if (toolKind(tool.name) !== 'plan') continue;
        const items = describeTool(tool).todos ?? [];
        if (!items.length) continue;
        const done = items.filter((item) => item.status === 'completed').length;
        return { items, done, total: items.length, active: items.find((item) => item.status === 'in_progress') ?? null, toolId: tool.id };
    }
    return null;
}

// ---------------------------------------------------------------- files

export type FileEntry = { path: string; changes: number; reads: number; firstToolId: string; lastToolId: string; deleted: boolean; moved: boolean };

const CHANGE_KINDS: ToolKind[] = ['edit', 'write', 'delete', 'move'];
export const isChangeKind = (kind: ToolKind) => CHANGE_KINDS.includes(kind);
/** Calls that only look: they never change the workspace. */
export const READ_ONLY_KINDS: ToolKind[] = ['read', 'search', 'find', 'list', 'git'];

const clean = (path: string) => path.replace(/^\/workspace\//, '').replace(/^\.\//, '');

/** The files a tool call is about (a move has two). */
export function toolPaths(tool: Pick<ToolPart, 'name' | 'input'>): string[] {
    const input = inputObject(tool.input);
    const text = (value: unknown) => (typeof value === 'string' && value && value !== '/workspace' && value !== '.' ? clean(value) : '');
    if (toolKind(tool.name) === 'move') return [text(input.from), text(input.to)].filter(Boolean);
    const path = text(input.path) || text(input.file_path) || text(input.filePath) || text(input.target_file);
    return path ? [path] : [];
}

/** Files changed (write/replace/delete/move) and files read, with counts and the first/last call to jump to. */
export function deriveFiles(session: Pick<Session, 'turns'>): { changed: FileEntry[]; read: FileEntry[] } {
    const files = new Map<string, FileEntry>();
    for (const tool of allTools(session)) {
        const kind = toolKind(tool.name);
        const change = isChangeKind(kind);
        if (!change && kind !== 'read') continue;
        if (tool.isError || tool.status === 'denied') continue;
        for (const path of toolPaths(tool)) {
            const entry = files.get(path) ?? { path, changes: 0, reads: 0, firstToolId: tool.id, lastToolId: tool.id, deleted: false, moved: false };
            if (change) entry.changes += 1;
            else entry.reads += 1;
            if (kind === 'delete') entry.deleted = true;
            if (kind === 'move') entry.moved = true;
            entry.lastToolId = tool.id;
            files.set(path, entry);
        }
    }
    const list = [...files.values()];
    return {
        changed: list.filter((file) => file.changes > 0).sort((a, b) => b.changes - a.changes || a.path.localeCompare(b.path)),
        read: list.filter((file) => file.changes === 0).sort((a, b) => b.reads - a.reads || a.path.localeCompare(b.path)),
    };
}

/** `+a −d` of a change call, when it can be known from the call itself. */
export function diffStat(tool: Pick<ToolPart, 'name' | 'input' | 'output' | 'isError' | 'status'>): { additions: number; deletions: number } | null {
    const view = describeTool(tool);
    if (view.diff) return { additions: view.diff.added.length, deletions: view.diff.removed.length };
    if (view.kind === 'write' && view.content !== undefined) return { additions: view.content ? view.content.replace(/\r?\n$/, '').split(/\r?\n/).length : 0, deletions: 0 };
    return null;
}

// ---------------------------------------------------------------- phases

export type Phase = { label: string; tone: 'ok' | 'err' | 'warn' | 'info' | 'plain' };

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Notices that mark a change of phase rather than something to read. Advisor and verifier events are matched by name
 * only (the platform does not document them as events): a phase that is not seen is simply not shown.
 */
export function phaseOf(event: Pick<JobEvent, 'type' | 'level' | 'payload' | 'message'>): Phase | null {
    if (event.level === 'error') return null;
    const payload = event.payload ?? {};
    const type = event.type;
    if (type === 'effort.assessed') return { label: str(payload.tier) ? `Effort assessed: ${str(payload.tier)}` : 'Effort assessed', tone: 'info' };
    if (type === 'agent.context_provided') return { label: 'Context fetched', tone: 'info' };
    if (type === 'agent.access_requested') return { label: 'Access requested', tone: 'warn' };
    if (type === 'access.auto_granted') return { label: 'Access granted by a platform link', tone: 'ok' };
    if (type === 'job.access_decided') {
        const approved = payload.approved === true || /approved|granted/i.test(event.message ?? '');
        const denied = payload.approved === false || /denied|not granted/i.test(event.message ?? '');
        return { label: approved && !denied ? 'Access granted' : denied ? 'Access denied' : 'Access decided', tone: approved && !denied ? 'ok' : denied ? 'warn' : 'plain' };
    }
    if (type === 'agent.capability_requested') return { label: 'Capability requested', tone: 'warn' };
    if (type === 'job.capability_decided') return { label: /refused|denied/i.test(event.message ?? '') ? 'Capability refused' : 'Capability granted', tone: /refused|denied/i.test(event.message ?? '') ? 'warn' : 'ok' };
    const role = /(?:^|\.)(advisor|verifier)(?:[._]|$)/.exec(type)?.[1];
    if (role) return { label: role === 'advisor' ? 'Advisor' : 'Verifier', tone: 'info' };
    if (type === 'workspace.seeded') return { label: 'Code checked out', tone: 'info' };
    if (type === 'job.validating') return { label: 'Validating the result', tone: 'info' };
    if (type === 'job.publishing') return { label: 'Publishing', tone: 'info' };
    if (type === 'job.input_provided') return { label: 'Answer provided', tone: 'info' };
    if (type === 'job.sub_agent_spawned') return { label: 'Sub-agent started', tone: 'info' };
    return null;
}

/** The effort assessment the controller recorded for the run. */
export function deriveEffort(events: readonly Pick<JobEvent, 'type' | 'payload'>[]): { tier: string; phases: string[]; reasons: string[]; pinned: boolean } | null {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.type !== 'effort.assessed') continue;
        const payload = event.payload ?? {};
        const tier = str(payload.tier);
        if (!tier) return null;
        const list = (value: unknown) => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);
        return { tier, phases: list(payload.phases), reasons: list(payload.reasons), pinned: payload.pinned === true };
    }
    return null;
}

// ---------------------------------------------------------------- errors, steps

export const toolFailedPart = (tool: Pick<ToolPart, 'isError' | 'status'>) => Boolean(tool.isError) || tool.status === 'denied';

export const toolDomId = (toolId: string) => `tool-${toolId}`;
export const itemDomId = (item: TranscriptItem) => (item.kind === 'tool' ? toolDomId(item.tool.id) : `item-${item.key}`);

export type ErrorRef = { domId: string; key: string; label: string };

/** Failed or denied calls and error notices, in transcript order: what j/k walk through. */
export function errorIndex(items: readonly TranscriptItem[]): ErrorRef[] {
    const refs: ErrorRef[] = [];
    for (const item of items) {
        if (item.kind === 'tool' && toolFailedPart(item.tool)) refs.push({ domId: itemDomId(item), key: item.key, label: describeTool(item.tool).target || item.tool.name });
        else if (item.kind === 'notice' && item.tone === 'err') refs.push({ domId: itemDomId(item), key: item.key, label: item.title });
    }
    return refs;
}

/** Steps used against the cap. The cap counts model calls, so `agent.usage.requests` wins; tool calls are the fallback. */
export function stepProgress(session: Pick<Session, 'usage' | 'toolCount'>, maxSteps: number | null | undefined, live: boolean): { used: number; max: number | null; ratio: number | null; indeterminate: boolean; basis: 'model calls' | 'tool calls' } {
    const fromUsage = session.usage?.requests ?? 0;
    const used = fromUsage > 0 ? fromUsage : session.toolCount;
    const max = typeof maxSteps === 'number' && maxSteps > 0 ? maxSteps : null;
    return { used, max, ratio: max ? Math.min(1, used / max) : null, indeterminate: !max && live, basis: fromUsage > 0 ? 'model calls' : 'tool calls' };
}

// ---------------------------------------------------------------- blocks

export type Block =
    | { kind: 'reads'; key: string; tools: ToolPart[] }
    | { kind: 'tools'; key: string; tools: ToolPart[] }
    | { kind: 'change'; key: string; tool: ToolPart }
    | { kind: 'phase'; key: string; item: Extract<TranscriptItem, { kind: 'notice' }>; phase: Phase }
    | { kind: 'item'; key: string; item: TranscriptItem };

/**
 * The transcript as blocks: consecutive read-only calls become one group, a write is its own row, other consecutive
 * calls (commands, plans, MCP) stay a group, and phase notices become slim dividers.
 */
export function toBlocks(items: readonly TranscriptItem[]): Block[] {
    const blocks: Block[] = [];
    for (const item of items) {
        const last = blocks[blocks.length - 1];
        if (item.kind === 'tool') {
            const kind = toolKind(item.tool.name);
            if (isChangeKind(kind)) blocks.push({ kind: 'change', key: item.key, tool: item.tool });
            else if (READ_ONLY_KINDS.includes(kind)) {
                if (last?.kind === 'reads') last.tools.push(item.tool);
                else blocks.push({ kind: 'reads', key: item.key, tools: [item.tool] });
            } else if (last?.kind === 'tools') last.tools.push(item.tool);
            else blocks.push({ kind: 'tools', key: item.key, tools: [item.tool] });
            continue;
        }
        if (item.kind === 'notice') {
            const phase = phaseOf(item.event);
            if (phase) {
                blocks.push({ kind: 'phase', key: item.key, item, phase });
                continue;
            }
        }
        blocks.push({ kind: 'item', key: item.key, item });
    }
    return blocks;
}

const baseName = (path: string) => path.split('/').pop() || path;

/** "Looked at 7 files · 2 searches", with the first file names for the collapsed row. */
export function readsSummary(tools: readonly Pick<ToolPart, 'name' | 'input'>[]): { title: string; names: string[]; more: number } {
    const paths = new Set<string>();
    const count = { search: 0, find: 0, list: 0, git: 0 };
    for (const tool of tools) {
        const kind = toolKind(tool.name);
        if (kind === 'read') for (const path of toolPaths(tool)) paths.add(path);
        else if (kind === 'search' || kind === 'find' || kind === 'list' || kind === 'git') count[kind] += 1;
    }
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const others = [count.search ? plural(count.search, 'search', 'searches') : '', count.find ? plural(count.find, 'file search', 'file searches') : '', count.list ? plural(count.list, 'listing', 'listings') : '', count.git ? plural(count.git, 'git check', 'git checks') : ''].filter(Boolean);
    const names = [...paths].map(baseName);
    const parts = paths.size ? [`Looked at ${plural(paths.size, 'file', 'files')}`, ...others] : others;
    const title = parts.length ? parts.join(' · ').replace(/^./, (c) => c.toUpperCase()) : 'Looked around';
    return { title, names: names.slice(0, 4), more: Math.max(0, names.length - 4) };
}

// ---------------------------------------------------------------- filter + search

export type ViewMode = 'all' | 'messages' | 'tools' | 'errors';
export const VIEW_MODES: Array<{ id: ViewMode; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'messages', label: 'Messages' },
    { id: 'tools', label: 'Tools' },
    { id: 'errors', label: 'Errors' },
];

const isError = (item: TranscriptItem) => (item.kind === 'tool' ? toolFailedPart(item.tool) : item.kind === 'notice' && item.tone === 'err');

/** What each mode keeps. Questions and present cards count as messages; phase notices stay in Messages and Tools to keep the structure. */
export function filterByMode(items: readonly TranscriptItem[], mode: ViewMode): TranscriptItem[] {
    if (mode === 'all') return [...items];
    if (mode === 'errors') return items.filter(isError);
    if (mode === 'tools') return items.filter((item) => item.kind === 'tool' || (item.kind === 'notice' && phaseOf(item.event) !== null) || isError(item));
    return items.filter((item) => item.kind === 'text' || item.kind === 'questions' || item.kind === 'present' || (item.kind === 'notice' && phaseOf(item.event) !== null));
}

/** Case-insensitive; a blank query matches nothing (it is "no search"). */
export const matchesQuery = (text: string, query: string): boolean => {
    const needle = query.trim().toLowerCase();
    return Boolean(needle) && text.toLowerCase().includes(needle);
};

/** DOM ids of the items that match a search, in order. */
export function searchMatches(items: readonly TranscriptItem[], query: string): string[] {
    if (!query.trim()) return [];
    return items.filter((item) => matchesQuery(itemText(item), query)).map(itemDomId);
}

export type Segment = { text: string; match: boolean };

/** Splits text around the matches of a query, for highlighting. Never returns empty segments. */
export function splitHighlight(text: string, query: string): Segment[] {
    const needle = query.trim().toLowerCase();
    if (!needle || !text) return [{ text, match: false }].filter((segment) => segment.text);
    const lower = text.toLowerCase();
    const segments: Segment[] = [];
    let at = 0;
    for (;;) {
        const found = lower.indexOf(needle, at);
        if (found < 0) break;
        if (found > at) segments.push({ text: text.slice(at, found), match: false });
        segments.push({ text: text.slice(found, found + needle.length), match: true });
        at = found + needle.length;
    }
    if (at < text.length) segments.push({ text: text.slice(at), match: false });
    return segments;
}

// ---------------------------------------------------------------- header

export type HeaderChip = { id: 'role' | 'model' | 'effort' | 'attempt'; label: string; title?: string };

export function headerChips(job: { agentProvider: string | null; agentModel: string | null; attempts: number; maxAttempts: number }, roleLabel: string, effort: ReturnType<typeof deriveEffort>): HeaderChip[] {
    const chips: HeaderChip[] = [{ id: 'role', label: roleLabel }];
    const model = [job.agentProvider, job.agentModel].filter(Boolean).join(' · ');
    if (model) chips.push({ id: 'model', label: model, title: 'Provider and model' });
    if (effort) chips.push({ id: 'effort', label: `${effort.tier} care`, title: [effort.pinned ? 'Set for the project' : 'Assessed from the ticket', ...effort.reasons].join('. ') });
    if (job.maxAttempts > 1 && job.attempts > 1) chips.push({ id: 'attempt', label: `Attempt ${job.attempts} of ${job.maxAttempts}` });
    return chips;
}

// ---------------------------------------------------------------- activity

export type ActivityEntry = { id: string; at: string; kind: 'orchestrator' | 'message' | 'claim' | 'capability' | 'access' | 'comment' | 'approval'; title: string; message: string | null; tone: 'ok' | 'err' | 'warn' | 'info' | 'plain' };

const ACTIVITY: Array<[RegExp, ActivityEntry['kind'], string]> = [
    [/^orchestrator\.action$/, 'orchestrator', 'Orchestrator'],
    [/^agent\.message_sent$/, 'message', 'Message to other agents'],
    [/^agent\.claim_recorded$/, 'claim', 'Claimed files'],
    [/^agent\.capability_requested$/, 'capability', 'Capability requested'],
    [/^job\.capability_decided$/, 'capability', 'Capability decided'],
    [/^agent\.access_requested$/, 'access', 'Access requested'],
    [/^job\.access_decided$/, 'access', 'Access decided'],
    [/^access\.auto_granted$/, 'access', 'Access granted by a link'],
    [/^agent\.comment_posted$/, 'comment', 'Comment posted'],
    [/^agent\.approval_denied$/, 'approval', 'Tool call denied'],
];

/** What happened around the agent (orchestrator, claims, requests, decisions, comments), newest first. */
export function deriveActivity(events: readonly JobEvent[]): ActivityEntry[] {
    const entries: ActivityEntry[] = [];
    for (const event of events) {
        const found = ACTIVITY.find(([pattern]) => pattern.test(event.type));
        if (!found) continue;
        entries.push({ id: event.id, at: event.createdAt, kind: found[1], title: found[2], message: event.message, tone: event.level === 'error' ? 'err' : event.level === 'warn' ? 'warn' : 'info' });
    }
    return entries.reverse();
}

// ---------------------------------------------------------------- outcome

export type ProblemGroup = { title: string; items: string[] };

const PROBLEM_TITLES: Array<[RegExp, string]> = [
    [/^agent\.(context|capability|access)_problems$|^agent\.(comment|message|environment)_refused$|^agent\.spawn_(refused|ignored)$/, 'What the agent asked for'],
    [/^review\./, 'Review'],
    [/^job\.cleanup_failed$/, 'Cleanup'],
];

/** Problems a reader should see on the outcome, grouped: publication, requests the platform refused, failed calls. */
export function validationProblems(validation: Record<string, unknown> | null | undefined, session: Pick<Session, 'items' | 'toolErrors'>): ProblemGroup[] {
    const groups = new Map<string, string[]>();
    const add = (title: string, text: string) => {
        const list = groups.get(title) ?? [];
        if (text && !list.includes(text)) list.push(text);
        groups.set(title, list);
    };
    const reason = str(validation?.publicationReason);
    if (validation?.publication === 'skipped' && reason) add('Publication', `Nothing was published: ${reason}`);
    const extras = Array.isArray(validation?.extraPublications) ? (validation.extraPublications as Array<Record<string, unknown>>) : [];
    for (const extra of extras) {
        const repo = str(extra?.repository) || 'another repository';
        if (str(extra?.error)) add('Publication', `${repo}: ${str(extra.error)}`);
        else if (str(extra?.skippedReason)) add('Publication', `${repo}: skipped, ${str(extra.skippedReason)}`);
    }
    for (const item of session.items) {
        if (item.kind !== 'notice' || (item.tone !== 'warn' && item.tone !== 'err')) continue;
        const title = PROBLEM_TITLES.find(([pattern]) => pattern.test(item.type))?.[1];
        if (title) add(title, item.message ?? item.title);
    }
    if (session.toolErrors) add('Tool calls', `${session.toolErrors} call${session.toolErrors === 1 ? '' : 's'} failed or ${session.toolErrors === 1 ? 'was' : 'were'} denied`);
    return [...groups.entries()].filter(([, items]) => items.length).map(([title, items]) => ({ title, items }));
}

export type FailureAction = { primary: 'retry' | 'retry-note' | 'tell' | 'settings'; secondary: 'retry' | 'retry-note' | 'settings' | null; hint: string };

/** The next step worth suggesting for a failure kind (`tell` only makes sense while the job is still running). */
export function failureAction(kind: string | null | undefined, live = false): FailureAction {
    if (live) return { primary: 'tell', secondary: null, hint: 'The agent is still working. Tell it how to get past this.' };
    switch (kind) {
        case 'artifact_rejected':
            return { primary: 'retry-note', secondary: null, hint: 'Say what the result must do differently; the next run is told.' };
        case 'agent_failure':
            return { primary: 'retry-note', secondary: null, hint: 'Describe what to avoid or use instead, then run it again.' };
        case 'publication_failure':
            return { primary: 'settings', secondary: 'retry', hint: 'Publishing needs repository access. Check the repository policy, then retry.' };
        case 'timeout':
            return { primary: 'settings', secondary: 'retry-note', hint: 'The run hit its time or step limit. Raise it in the policy, or narrow the task.' };
        case 'infrastructure_failure':
        case 'provisioning_failure':
            return { primary: 'retry', secondary: 'settings', hint: 'A worker could not be started. Retrying usually works; check the runtime settings if it repeats.' };
        case 'agent_host_unreachable':
        case 'controller_restart':
            return { primary: 'retry', secondary: null, hint: 'Nothing is wrong with the task: the run was interrupted. Retry it.' };
        default:
            return { primary: 'retry', secondary: 'retry-note', hint: 'Run it again, optionally with a note on what to change.' };
    }
}
