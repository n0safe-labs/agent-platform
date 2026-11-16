/** Pure helpers for the assistant chat: example prompts, tool-step labels, page context, grouping. No UI. */

export const EXAMPLE_PROMPTS = [
    'Review pull request 103 of owner/repo',
    'Test the checkout of <app> on staging with real API calls',
    'What is running on production for <project>?',
    'Look into why the nightly job failed',
] as const;

/** The examples, with `<app>` and `<project>` filled in when a project was picked. */
export function examplePrompts(project?: string | null): string[] {
    return EXAMPLE_PROMPTS.map((prompt) => fillProject(prompt, project));
}

/** `<app>` and `<project>` replaced by the picked project's name; unchanged when none is picked. */
export function fillProject(text: string, project?: string | null): string {
    const name = project?.trim();
    return name ? text.replace(/<app>|<project>/g, name) : text;
}

export interface Capability {
    id: 'review' | 'test' | 'investigate' | 'where' | 'docs' | 'remember' | 'latest' | 'failed' | 'waiting' | 'release';
    title: string;
    example: string;
    prompt: string;
}

/** The tiles of the empty state: what the assistant can do, each with a sentence to start from. */
export const CAPABILITIES: Capability[] = [
    { id: 'latest', title: 'Review the latest pull request', example: 'Review the latest pull request of <project>', prompt: 'Review the latest pull request of <project>' },
    { id: 'failed', title: 'What failed today?', example: 'What failed today?', prompt: 'What failed today?' },
    { id: 'waiting', title: 'What is waiting for me?', example: 'What is waiting for me?', prompt: 'What is waiting for me?' },
    { id: 'release', title: 'Summarize the last release', example: 'Summarize the last release', prompt: 'Summarize the last release' },
    { id: 'review', title: 'Review a pull request', example: 'Review pull request 103 of owner/repo', prompt: 'Review pull request <number> of <owner/repo>' },
    { id: 'test', title: 'Test an app on staging', example: 'Test the checkout of <app> on staging with real API calls', prompt: 'Test the checkout of <app> on staging with real API calls' },
    { id: 'investigate', title: 'Investigate a failing job', example: 'Look into why the nightly job failed', prompt: 'Look into why <the nightly job> failed' },
    { id: 'where', title: 'What runs where?', example: 'What is running on production for <project>?', prompt: 'What is running on production for <project>?' },
    { id: 'docs', title: 'Search our docs', example: 'Search the docs for how we deploy', prompt: 'Search our docs for <topic>' },
    { id: 'remember', title: 'Remember a convention', example: 'Remember that we squash-merge every pull request', prompt: 'Remember that <a convention to keep>' },
];

/** True while an example still has a placeholder the person must fill in. */
export function hasPlaceholder(text: string): boolean {
    return /<[a-z][a-z -]*>/i.test(text);
}

const TOOL_LABELS: Array<[RegExp, string]> = [
    [/knowledge|search_docs|docs/i, 'Searched knowledge'],
    [/memor/i, 'Checked what it remembers'],
    [/environment/i, 'Looked up environments'],
    [/project|scope|repositor/i, 'Looked up projects'],
    [/review|investigat|start|launch|test/i, 'Prepared the work'],
    [/job|run/i, 'Looked at jobs'],
    [/pull|ticket|issue|commit|release|link|url/i, 'Looked at the change'],
];

/** "Searched knowledge", "Looked up projects": a tool step in words, never the raw tool name. */
export function toolLabel(toolName: string | null | undefined): string {
    const name = (toolName ?? '').trim();
    if (!name) return 'Worked on it';
    for (const [pattern, label] of TOOL_LABELS) if (pattern.test(name)) return label;
    const words = name.replace(/[_.\-:]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
    return words ? `Used ${words}` : 'Worked on it';
}

/** The job id when the route is a job page. */
export function jobIdFromPath(pathname: string): string | null {
    const match = /^\/jobs\/([^/?#]+)/.exec(pathname);
    if (!match?.[1]) return null;
    try {
        return decodeURIComponent(match[1]);
    } catch {
        return match[1];
    }
}

/** What to tell the assistant about the page the person is on; only job pages say anything. */
export function pageContext(pathname: string): string | undefined {
    const jobId = jobIdFromPath(pathname);
    return jobId ? `I am looking at job ${jobId}.` : undefined;
}

/** The context goes into the first message of a conversation only. */
export function withContext(text: string, context: string | undefined, isFirstMessage: boolean): string {
    return context && isFirstMessage ? `[Context: ${context}]\n\n${text}` : text;
}

export const MAX_MESSAGE = 8000;

/** `?ask=` text ready to send, or null when there is nothing to send. */
export function cleanAsk(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const text = value.trim().slice(0, MAX_MESSAGE);
    return text || null;
}

/** Enter sends, Shift+Enter writes a new line; never while an input method is composing. */
export function shouldSend(event: { key: string; shiftKey: boolean; isComposing?: boolean; ctrlKey?: boolean; metaKey?: boolean }): boolean {
    return event.key === 'Enter' && !event.shiftKey && !event.isComposing;
}

export type ThreadItem<T extends { id: string; role: string }> = { kind: 'message'; message: T } | { kind: 'steps'; messages: T[] };

/** Consecutive tool messages become one collapsed group; the rest stay as they are. */
export function groupMessages<T extends { id: string; role: string }>(messages: T[]): Array<ThreadItem<T>> {
    const items: Array<ThreadItem<T>> = [];
    for (const message of messages) {
        const last = items[items.length - 1];
        if (message.role === 'tool') {
            if (last?.kind === 'steps') last.messages.push(message);
            else items.push({ kind: 'steps', messages: [message] });
        } else items.push({ kind: 'message', message });
    }
    return items;
}

/** What the server already sent plus what it just returned, by id, order kept. */
export function mergeMessages<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
    const byId = new Map(existing.map((message) => [message.id, message] as const));
    for (const message of incoming) byId.set(message.id, message);
    return [...byId.values()];
}

/** A short title for a list row when the server gave none. */
export function conversationTitle(title: string): string {
    return title.trim() || 'New conversation';
}

const LAST_KEY = 'ap-assistant-last';

/** The conversation the side panel and the chat page share. Storage can be blocked: then nothing is remembered. */
export function readLastConversation(): string | null {
    try {
        return window.localStorage.getItem(LAST_KEY) || null;
    } catch {
        return null;
    }
}

export function rememberConversation(id: string | null): void {
    try {
        if (id) window.localStorage.setItem(LAST_KEY, id);
        else window.localStorage.removeItem(LAST_KEY);
    } catch {
        /* storage blocked */
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Chat thread view-models.

/** Poll `messages` this often while the assistant is working, never otherwise. */
export const POLL_MS = 1000;
export const pollInterval = (busy: boolean | undefined): number | false => (busy ? POLL_MS : false);

export type StepStatus = 'running' | 'ok' | 'error';

/** The shape the thread needs from a message; the generated client type satisfies it. */
export interface MessageLike {
    id: string;
    role: string;
    content: string;
    toolName: string | null;
    createdAt: string;
    tool: { name: string; label: string; status: StepStatus; args: Record<string, unknown>; ms: number | null; card: unknown; error: string | null } | null;
}

export interface StepView<M extends MessageLike> {
    id: string;
    message: M;
    name: string;
    label: string;
    status: StepStatus;
    args: Record<string, unknown>;
    ms: number | null;
    error: string | null;
    card: NonNullable<M['tool']>['card'] | null;
    startedAt: string;
    /** The first line of what the tool returned, for the row (never a secret: tool results are already redacted). */
    summary: string;
    /** The whole result, clipped, for the expanded row. */
    result: string;
}

/** One tool message as a step; messages from before tool calls carried data fall back to their tool name. */
export function stepOf<M extends MessageLike>(message: M): StepView<M> {
    const tool = message.tool;
    return {
        id: message.id,
        message,
        name: tool?.name ?? message.toolName ?? '',
        label: tool?.label.trim() || toolLabel(message.toolName),
        status: tool?.status ?? 'ok',
        args: tool?.args ?? {},
        ms: tool?.ms ?? null,
        error: tool?.error ?? null,
        card: tool?.card ?? null,
        startedAt: message.createdAt,
        summary: resultSummary(message.content),
        result: (message.content ?? '').slice(0, 4000),
    };
}

/**
 * One entry per thing the person sees: their message, an assistant reply with the steps that led to it, or steps without a
 * reply (still working, stopped, or the reply failed).
 */
export type Turn<M extends MessageLike> = { kind: 'user'; message: M } | { kind: 'reply'; message: M; steps: Array<StepView<M>> } | { kind: 'steps'; steps: Array<StepView<M>> };

export function groupTurns<M extends MessageLike>(messages: M[]): Array<Turn<M>> {
    const turns: Array<Turn<M>> = [];
    let steps: Array<StepView<M>> = [];
    const flush = () => {
        if (steps.length) turns.push({ kind: 'steps', steps });
        steps = [];
    };
    for (const message of messages) {
        if (message.role === 'tool') steps.push(stepOf(message));
        else if (message.role === 'assistant') {
            turns.push({ kind: 'reply', message, steps });
            steps = [];
        } else {
            flush();
            turns.push({ kind: 'user', message });
        }
    }
    flush();
    return turns;
}

/** “Used 3 tools”, “Used 1 tool · 1 failed”, “Working · 2 of 3 done”. */
export function stepsSummary(steps: Array<{ status: StepStatus }>, live = false): string {
    const total = steps.length;
    const failed = steps.filter((step) => step.status === 'error').length;
    const running = steps.filter((step) => step.status === 'running').length;
    if (live) return total ? `Working · ${total - running} of ${total} done` : 'Working';
    const base = `Used ${total} tool${total === 1 ? '' : 's'}`;
    return failed ? `${base} · ${failed} failed` : base;
}

/** Short elapsed time of a step: 840 ms, 1.2 s, 1 m 5 s. */
export function stepDuration(ms: number | null | undefined): string {
    if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds} s`;
    return `${Math.floor(seconds / 60)} m ${seconds % 60} s`;
}

/** Elapsed time of a step that has not finished: from when it appeared. */
export function runningMs(startedAt: string, now: number): number | null {
    const start = new Date(startedAt).getTime();
    return Number.isNaN(start) ? null : Math.max(0, now - start);
}

/** The first non-empty line of a tool result, for the collapsed row. */
export function resultSummary(content: string | null | undefined): string {
    const line = (content ?? '').split('\n').map((entry) => entry.trim()).find(Boolean) ?? '';
    return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}

/** "query=deploy · limit=5": the arguments of a call on one line, the way a card header shows them. */
export function argsPreview(args: Record<string, unknown>, max = 96): string {
    const parts = argRows(args).map((row) => `${row.key.replace(/ /g, '_')}=${row.value.split('\n')[0] ?? ''}`);
    const text = parts.join(' · ');
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Steps that are the same call with the same arguments, in a row, shown once with how many times it ran. */
export interface CoalescedStep<M extends MessageLike> {
    key: string;
    step: StepView<M>;
    count: number;
}

export function coalesceSteps<M extends MessageLike>(steps: ReadonlyArray<StepView<M>>): Array<CoalescedStep<M>> {
    const out: Array<CoalescedStep<M>> = [];
    for (const step of steps) {
        const key = `${step.name}:${JSON.stringify(step.args)}`;
        const last = out[out.length - 1];
        if (last && last.key === key) {
            last.count += 1;
            // The latest run is the state that matters; the row still says how many times it happened.
            last.step = step;
            continue;
        }
        out.push({ key, step, count: 1 });
    }
    return out;
}

/** The arguments of a call as tidy key/value rows; nested values are compact JSON, empty ones are left out. */
export function argRows(args: Record<string, unknown>): Array<{ key: string; value: string }> {
    const rows: Array<{ key: string; value: string }> = [];
    for (const [key, value] of Object.entries(args)) {
        if (value === null || value === undefined || value === '') continue;
        const text = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
        rows.push({ key: key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'), value: text.length > 600 ? `${text.slice(0, 600)}…` : text });
    }
    return rows;
}

/** Clock time for the hover title of a message; empty for a message not saved yet. */
export function clockTime(iso: string | null | undefined): string {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The last thing the person said, for the Up arrow in an empty composer. */
export function lastUserText(messages: Array<{ role: string; content: string }>): string | null {
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        if (message?.role === 'user') return stripContext(message.content);
    }
    return null;
}

/** The page context is added to a first message for the assistant; the person never typed it. */
export function stripContext(text: string): string {
    return text.replace(/^\[Context:[^\]]*\]\n\n/, '');
}

// ---------------------------------------------------------------------------------------------------------------------
// Composer: slash commands and the character counter.

export interface SlashCommand {
    name: string;
    title: string;
    hint: string;
    /** Inserted into the composer; the person completes what is in <angle brackets>. */
    template: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
    { name: 'review', title: 'Review a pull request', hint: 'repository and number', template: 'Review pull request <number> of <owner/repo>' },
    { name: 'job', title: 'Explain a job', hint: 'job id', template: 'Explain what happened in job <job-id> and suggest the next step' },
    { name: 'triage', title: 'Triage what is waiting', hint: 'no arguments', template: 'Triage what is waiting for me: list the approvals and requests, then suggest what to handle first' },
    { name: 'compare', title: 'Compare two jobs', hint: 'two job ids', template: 'Compare jobs <job-a> and <job-b>: what differed in the result and why' },
    { name: 'learn', title: 'Remember a convention', hint: 'the convention', template: 'Remember that <convention to keep>' },
    { name: 'test', title: 'Test an app', hint: 'app and environment', template: 'Test <what to check> of <app> on staging with real API calls' },
    { name: 'investigate', title: 'Investigate a problem', hint: 'a job or symptom', template: 'Investigate why <job or symptom> failed' },
    { name: 'projects', title: 'List projects', hint: 'optional filter', template: 'List the projects I can work on' },
    { name: 'environments', title: 'Show environments', hint: 'what runs where', template: 'What runs where for <project>?' },
];

/** The placeholders of a template, in the order the person fills them. */
export function commandPlaceholders(template: string): string[] {
    return [...template.matchAll(/<([^<>]+)>/g)].map((match) => match[1]!.trim()).filter(Boolean);
}

/** The arguments typed after `/command`; empty when nothing follows it. */
export function commandArguments(draft: string): string[] {
    return draft.replace(/^\/[a-z]+\s*/i, '').trim().split(/\s+/).filter(Boolean);
}

export interface CommandPreview {
    command: SlashCommand;
    args: string[];
    /** Placeholders the person still has to fill. */
    missing: string[];
    ready: boolean;
    /** The exact instruction that would be sent, placeholders left in until they are filled. */
    text: string;
}

/**
 * What `/command args` will send, before it is sent. Arguments fill the template's placeholders in order; what is left over
 * stays a placeholder and is named in `missing`. Null when the draft is not a known command.
 */
export function commandPreview(draft: string): CommandPreview | null {
    const command = slashCommand(draft);
    if (!command) return null;
    const args = commandArguments(draft);
    const holes = commandPlaceholders(command.template);
    // One placeholder takes the whole tail (a convention is several words); several take one argument each.
    const filled = holes.length === 1 ? (args.length ? [args.join(' ')] : []) : args;
    let text = command.template;
    for (const arg of filled) {
        const hole = /<[^<>]+>/.exec(text);
        if (!hole) break;
        text = `${text.slice(0, hole.index)}${arg}${text.slice(hole.index + hole[0].length)}`;
    }
    const missing = holes.slice(filled.length);
    return { command, args, missing, ready: missing.length === 0, text };
}

/** While the composer holds only `/word`, the commands that match it; null when it is something else. */
export function slashMatches(draft: string): SlashCommand[] | null {
    const match = /^\/([a-z]*)$/i.exec(draft);
    if (!match) return null;
    const query = (match[1] ?? '').toLowerCase();
    return SLASH_COMMANDS.filter((command) => command.name.startsWith(query));
}

/** `/review 12 of a/b` is a command with arguments: the template with nothing to fill from them, or null. */
export function slashCommand(draft: string): SlashCommand | null {
    const match = /^\/([a-z]+)(?:\s|$)/i.exec(draft);
    return SLASH_COMMANDS.find((command) => command.name === match?.[1]?.toLowerCase()) ?? null;
}

/** Text for the composer after picking a command: the template, or the template followed by what was typed after it. */
export function expandSlash(draft: string): string {
    const command = slashCommand(draft);
    if (!command) return draft;
    const rest = draft.replace(/^\/[a-z]+\s*/i, '').trim();
    return rest ? `${command.template.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()} ${rest}` : command.template;
}

/** The first `<placeholder>` of a template, so the composer can select it for typing over. */
export function firstPlaceholder(text: string): { start: number; end: number } | null {
    const match = /<[a-z][^<>]*>/i.exec(text);
    return match ? { start: match.index, end: match.index + match[0].length } : null;
}

/** The counter appears near the limit only. */
export function charCounter(length: number, max = MAX_MESSAGE): { show: boolean; left: number; over: boolean } {
    return { show: length >= max * 0.8, left: max - length, over: length > max };
}

/** Why sending is not possible right now, in words; null when it is. */
export function sendBlock(state: { ready: boolean; busy: boolean; sending: boolean; length: number }): string | null {
    if (!state.ready) return 'The assistant is not set up yet.';
    if (state.busy || state.sending) return 'The assistant is still working. Stop it or wait for the answer.';
    if (state.length > MAX_MESSAGE) return `Messages are limited to ${MAX_MESSAGE.toLocaleString('en')} characters.`;
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Conversation list.

/** Conversations whose title or project contains every word typed. */
export function filterConversations<T extends { title: string; scope: string | null }>(list: T[], query: string): T[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return list;
    return list.filter((entry) => {
        const haystack = `${conversationTitle(entry.title)} ${entry.scope ?? ''}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
    });
}

/** The project part of `<platform>:<project>`. */
export function scopeName(scope: string | null | undefined): string {
    return scope ? scope.slice(scope.indexOf(':') + 1) : '';
}

// ---------------------------------------------------------------------------------------------------------------------
// Work started or looked at in the conversation, so the chat can link back to the job pages.

export interface RelatedJob {
    id: string;
    title: string;
    state: string;
    repository: string | null;
    /** The dashboard address the tool returned, when it had one. */
    href: string | null;
}

interface JobLike {
    id: string;
    title?: unknown;
    state?: unknown;
    repository?: unknown;
    href?: unknown;
}

const isJobLike = (value: unknown): value is JobLike => typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string';
const asText = (value: unknown, fallback = ''): string => (typeof value === 'string' && value.trim() ? value : fallback);

/** Every job a conversation mentions, in first-seen order: tool cards, proposals, and the actions of a reply. */
/** Messages whose text, tool label or arguments contain every word typed (case-insensitive). */
export function findMessageIds(
    messages: ReadonlyArray<{ id: string; content: string; toolName?: string | null; tool?: { label?: string | null; args?: Record<string, unknown> | null } | null }>,
    query: string,
): string[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return messages
        .filter((message) => {
            const haystack = `${message.content} ${message.toolName ?? ''} ${message.tool?.label ?? ''} ${message.tool?.args ? JSON.stringify(message.tool.args) : ''}`.toLowerCase();
            return words.every((word) => haystack.includes(word));
        })
        .map((message) => message.id);
}

export function relatedJobs(
    messages: ReadonlyArray<{
        actions?: ReadonlyArray<{ label?: string; jobId?: string | null; href?: string | null }> | null | undefined;
        tool?: { card?: unknown } | null | undefined;
    }>,
): RelatedJob[] {
    const found = new Map<string, RelatedJob>();
    const add = (job: JobLike, fallbackTitle = '') => {
        const previous = found.get(job.id);
        found.set(job.id, {
            id: job.id,
            title: asText(job.title, previous?.title || fallbackTitle || `Job ${job.id.slice(0, 8)}`),
            state: asText(job.state, previous?.state ?? ''),
            repository: asText(job.repository, previous?.repository ?? '') || null,
            href: asText(job.href, previous?.href ?? '') || null,
        });
    };
    for (const message of messages) {
        const card = message.tool?.card as { type?: unknown; job?: unknown; items?: unknown; jobId?: unknown; title?: unknown } | null | undefined;
        if (card) {
            if (card.type === 'job' && isJobLike(card.job)) add(card.job);
            if (card.type === 'jobs' && Array.isArray(card.items)) for (const item of card.items) if (isJobLike(item)) add(item);
            if (card.type === 'proposal' && typeof card.jobId === 'string') add({ id: card.jobId, title: card.title }, asText(card.title));
        }
        for (const action of message.actions ?? []) {
            if (!action.jobId) continue;
            add({ id: action.jobId, href: action.href }, asText(action.label));
        }
    }
    return [...found.values()];
}

// ---------------------------------------------------------------------------------------------------------------------
// Day separators and per-conversation drafts.

/** The local day of a timestamp, for comparing two messages; '' when it is not a date. */
export function dayKey(iso: string | null | undefined): string {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** "Today", "Yesterday", the weekday inside a week, then a short date. */
export function dayLabel(iso: string, now = new Date()): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const then = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((start - then) / 86_400_000);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days > 1 && days < 7) return date.toLocaleDateString(undefined, { weekday: 'long' });
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

// ---------------------------------------------------------------------------------------------------------------------
// Opening the side panel from anywhere (a job action, a card) with a prompt or a conversation.

/** An absolute permalink to one message of a conversation (the chat route scrolls to it). */
export function messageUrl(conversationId: string, messageId: string, origin = typeof window === 'undefined' ? '' : window.location.origin): string {
    const query = new URLSearchParams({ c: conversationId, m: messageId }).toString();
    return `${origin}/chat?${query}`;
}

/** The question the dashboard asks about a job, worded so the assistant has the id as well as the human reference. */
export function jobQuestion(job: { id: string; sourceRef: string; issueTitle?: string | null }): string {
    return `Explain what happened in job ${job.sourceRef}${job.issueTitle ? ` (${job.issueTitle})` : ''}, job ID ${job.id}, and suggest the next step.`;
}

/** A job the conversation keeps in front of it: every message carries it until the person clears it. */
export interface PinnedJob {
    id: string;
    title: string;
    sourceRef?: string | null;
}

/** The first question about a pinned job; ids stay exact so the assistant quotes the right one. */
export function jobFollowUpQuestion(job: PinnedJob): string {
    return `About job ${job.sourceRef ? `${job.sourceRef} ` : ''}(${job.id}${job.title ? `, “${job.title}”` : ''}): what should I know, and what is the next step?`;
}

/** The pinned job added to the front of a message the person sends while it is pinned. */
export function withPinnedJob(text: string, job: PinnedJob | null | undefined): string {
    if (!job) return text;
    return `[Job context: ${job.title || job.sourceRef || 'job'} · ${job.id}]\n\n${text}`;
}

/** What the chip says; the full id is in the title attribute. */
export function pinnedJobLabel(job: PinnedJob): string {
    return job.title.trim() || job.sourceRef?.trim() || `Job ${job.id.slice(0, 8)}`;
}

const JOB_CONTEXT_PREFIX = 'ap-assistant-job-context:';

export function readPinnedJob(conversationId: string | null): PinnedJob | null {
    if (typeof window === 'undefined' || !conversationId) return null;
    try {
        const raw = window.localStorage.getItem(`${JOB_CONTEXT_PREFIX}${conversationId}`);
        const parsed = raw ? (JSON.parse(raw) as Partial<PinnedJob>) : null;
        return parsed && typeof parsed.id === 'string' && parsed.id ? { id: parsed.id, title: String(parsed.title ?? ''), sourceRef: typeof parsed.sourceRef === 'string' ? parsed.sourceRef : null } : null;
    } catch {
        return null;
    }
}

export function writePinnedJob(conversationId: string | null, job: PinnedJob | null): void {
    if (typeof window === 'undefined' || !conversationId) return;
    try {
        const key = `${JOB_CONTEXT_PREFIX}${conversationId}`;
        if (job) window.localStorage.setItem(key, JSON.stringify(job));
        else window.localStorage.removeItem(key);
    } catch {
        /* storage blocked */
    }
}

export const ASSISTANT_OPEN_EVENT = 'ap-assistant-open';

export interface AssistantOpenDetail {
    /** Send this as a new conversation. */
    prompt?: string;
    /** Show this conversation instead of the last one. */
    conversationId?: string | null;
}

export function openAssistant(detail: AssistantOpenDetail = {}): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent<AssistantOpenDetail>(ASSISTANT_OPEN_EVENT, { detail }));
}

const DRAFT_PREFIX = 'ap-assistant-draft:';

/** A draft per conversation, so switching away and back never loses what was typed. */
export function readDraft(key: string): string {
    if (typeof window === 'undefined') return '';
    try {
        return window.localStorage.getItem(`${DRAFT_PREFIX}${key}`) ?? '';
    } catch {
        return '';
    }
}

export function writeDraft(key: string, value: string): void {
    if (typeof window === 'undefined') return;
    try {
        if (value) window.localStorage.setItem(`${DRAFT_PREFIX}${key}`, value);
        else window.localStorage.removeItem(`${DRAFT_PREFIX}${key}`);
    } catch {
        /* storage blocked */
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Highlighting search terms in a snippet.

export interface TextPart {
    text: string;
    match: boolean;
}

/** Splits `text` so every word of `query` (at least 2 letters) is its own marked part. Nothing is ever turned into markup. */
export function highlightTerms(text: string, query: string): TextPart[] {
    const words = [...new Set(query.toLowerCase().split(/[\s,;:()"']+/).filter((word) => word.length >= 2))].sort((a, b) => b.length - a.length);
    if (!text) return [];
    if (!words.length) return [{ text, match: false }];
    const pattern = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    const parts: TextPart[] = [];
    let cursor = 0;
    for (const found of text.matchAll(pattern)) {
        const index = found.index ?? 0;
        if (index > cursor) parts.push({ text: text.slice(cursor, index), match: false });
        parts.push({ text: found[0], match: true });
        cursor = index + found[0].length;
    }
    if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
    return parts;
}

// ---------------------------------------------------------------------------------------------------------------------
// Conversation list: pinned group, export filename.

/** Pinned conversations first (in their order), then the others (in their order). */
export function groupConversations<T extends { pinned: boolean }>(list: T[]): { pinned: T[]; others: T[] } {
    return { pinned: list.filter((entry) => entry.pinned), others: list.filter((entry) => !entry.pinned) };
}

/** A file name safe to save: the server's name without path parts or odd characters, `.md` guaranteed. */
export function exportFilename(filename: string | null | undefined, fallbackTitle = 'conversation'): string {
    const base = (filename ?? '').split(/[\\/]/).pop() ?? '';
    const clean = base.replace(/[^\w.\- ]+/g, '-').replace(/^[.\- ]+/, '').trim();
    const name = clean || `${fallbackTitle.replace(/[^\w.\- ]+/g, '-').trim() || 'conversation'}.md`;
    return /\.md$/i.test(name) ? name : `${name}.md`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Message actions: suggestions, feedback, edits and what the cache holds after them.

export type Feedback = 'up' | 'down';

/** Clicking the selected thumb clears it; clicking the other one switches. */
export function nextFeedback(current: Feedback | null | undefined, clicked: Feedback): Feedback | null {
    return current === clicked ? null : clicked;
}

/** Why the thumb was given, trimmed and bounded; empty means no reason. */
export function feedbackReason(reason: string | null | undefined): string | null {
    const text = (reason ?? '').trim().slice(0, 500);
    return text || null;
}

/** What is sent for a thumb: clearing it carries no reason, a value carries the optional words. */
export function feedbackSubmission(value: Feedback | null, reason?: string | null): { value: Feedback | null; reason: string | null } {
    return { value, reason: value ? feedbackReason(reason) : null };
}

/** The same messages with one message's thumb changed. */
export function withFeedback<M extends { id: string; feedback: Feedback | null }>(messages: M[], id: string, value: Feedback | null): M[] {
    return messages.map((message) => (message.id === id ? { ...message, feedback: value } : message));
}

/** Follow-up chips: trimmed, no empty or repeated ones, at most `max`; none while the assistant works or after the person moved on. */
export function visibleSuggestions(suggestions: readonly string[] | null | undefined, state: { busy: boolean; latest: boolean }, max = 4): string[] {
    if (state.busy || !state.latest || !suggestions) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of suggestions) {
        const text = raw.trim().slice(0, 200);
        const key = text.toLowerCase();
        if (!text || seen.has(key)) continue;
        seen.add(key);
        out.push(text);
        if (out.length >= max) break;
    }
    return out;
}

/** Ids of the messages the actions apply to: the last assistant reply, the last thing the person said. */
export function actionTargets(messages: Array<{ id: string; role: string }>): { lastReplyId: string | null; lastUserId: string | null } {
    let lastReplyId: string | null = null;
    let lastUserId: string | null = null;
    for (const message of messages) {
        if (message.role === 'assistant') lastReplyId = message.id;
        else if (message.role === 'user') lastUserId = message.id;
    }
    return { lastReplyId, lastUserId };
}

/**
 * The cached messages after a rewrite: an edit drops everything from the edited message on, a regenerate drops what followed
 * the last thing the person said; what the server returned is merged on top. The next poll settles anything still off.
 */
export function mergeRewrite<T extends { id: string; role: string }>(existing: T[], incoming: T[], from: { editedId: string } | { regenerate: true }): T[] {
    let cut = existing.length;
    if ('editedId' in from) {
        const index = existing.findIndex((message) => message.id === from.editedId);
        if (index >= 0) cut = index;
    } else {
        for (let index = existing.length - 1; index >= 0; index--) {
            if (existing[index]?.role === 'user') {
                cut = index + 1;
                break;
            }
        }
    }
    return mergeMessages(existing.slice(0, cut), incoming);
}

// ---------------------------------------------------------------------------------------------------------------------
// Composer: `@project` and `#pull request` mentions.

/** `owner/name`: what a project or repository is written as in a message. */
export const isRepositoryName = (text: string): boolean => /^[\w.-]+\/[\w.-]+$/.test(text);

export type Mention =
    | { kind: 'project'; query: string; start: number; end: number }
    | { kind: 'pull_request'; query: string; start: number; end: number; repository: string };

/**
 * What the person is typing at the caret: `@word` (pick a project) or `#word` after `owner/name` (pick a pull request), or just
 * `#word` when the conversation already has a repository. `start..end` is the text a pick replaces. Null otherwise.
 */
export function detectMention(text: string, caret: number, defaultRepository?: string | null): Mention | null {
    const end = Math.max(0, Math.min(caret, text.length));
    const before = text.slice(0, end);
    const project = /(^|\s)@([\w.\-/]*)$/.exec(before);
    if (project) {
        const query = project[2] ?? '';
        return { kind: 'project', query, start: end - query.length - 1, end };
    }
    const pull = /(^|\s)([\w.-]+\/[\w.-]+)?#([^\s#]*)$/.exec(before);
    if (pull) {
        const written = pull[2];
        const query = pull[3] ?? '';
        if (written) return { kind: 'pull_request', query, repository: written, start: end - query.length - 1 - written.length, end };
        const fallback = defaultRepository?.trim();
        if (fallback && isRepositoryName(fallback)) return { kind: 'pull_request', query, repository: fallback, start: end - query.length - 1, end };
    }
    return null;
}

/** The text and caret after a pick: the mention replaced by `replacement` and a space. */
export function applyMention(text: string, mention: Pick<Mention, 'start' | 'end'>, replacement: string): { text: string; caret: number } {
    const after = text.slice(mention.end);
    const spacer = after.startsWith(' ') ? '' : ' ';
    const next = `${text.slice(0, mention.start)}${replacement}${spacer}${after}`;
    return { text: next, caret: mention.start + replacement.length + 1 };
}

/** Projects matching what was typed after `@`: label starts with it first, then contains it; at most `max`. */
export function matchPlaces<T extends { label: string }>(places: T[], query: string, max = 8): T[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return places.slice(0, max);
    const starts: T[] = [];
    const contains: T[] = [];
    for (const place of places) {
        const label = place.label.toLowerCase();
        if (label.startsWith(needle) || label.split('/')[1]?.startsWith(needle)) starts.push(place);
        else if (label.includes(needle)) contains.push(place);
    }
    return [...starts, ...contains].slice(0, max);
}

/** `owner/name#number`, what a picked pull request becomes in the message. */
export const pullRequestRef = (repository: string, number: number): string => `${repository}#${number}`;
