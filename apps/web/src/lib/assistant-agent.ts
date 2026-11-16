/** Sub-agents started from a conversation: status grouping, card labels and form validation. Pure, no UI. */

import { TERMINAL_STATES, duration, relativeTime, stateMeta } from './format';

export const MAX_AGENT_INSTRUCTION = 6000;
export const MAX_AGENT_TEXT = 4000;
export const MAX_AGENT_TITLE = 160;
export const MAX_AGENT_PLACE = 300;

/** The card fields the assistant contract returns for a job it owns inside a conversation. */
export interface SubAgent {
    jobId: string;
    title: string;
    state: string;
    role: string;
    repository: string | null;
    project: string | null;
    createdAt: string;
    updatedAt: string;
    href: string;
    lastActivity: { type: string; message: string | null; at: string } | null;
    question: string | null;
    summary: string | null;
    /** Tokens the job reported; null means the host did not report usage. */
    usage: { inputTokens: number; outputTokens: number; calls: number } | null;
}

export type AgentGroup = 'waiting' | 'active' | 'done';

export const AGENT_GROUPS: ReadonlyArray<{ key: AgentGroup; label: string }> = [
    { key: 'waiting', label: 'Waiting for you' },
    { key: 'active', label: 'Working' },
    { key: 'done', label: 'Finished' },
];

const time = (iso: string | null | undefined): number => {
    const ms = iso ? new Date(iso).getTime() : 0;
    return Number.isNaN(ms) ? 0 : ms;
};

export const isTerminalAgent = (agent: Pick<SubAgent, 'state'>): boolean => TERMINAL_STATES.includes(agent.state);

/** A blocked agent needs a person, so it comes before work that is still moving. Terminal states are always done. */
export function agentGroup(agent: Pick<SubAgent, 'state' | 'question'>): AgentGroup {
    if (isTerminalAgent(agent)) return 'done';
    if (agent.question?.trim() || agent.state === 'WAITING_FOR_INPUT') return 'waiting';
    return 'active';
}

/** Waiting, then working, then finished; newest activity first inside each group. */
export function sortAgents<T extends Pick<SubAgent, 'state' | 'question' | 'updatedAt'>>(agents: ReadonlyArray<T>): T[] {
    const weight: Record<AgentGroup, number> = { waiting: 0, active: 1, done: 2 };
    return [...agents].sort((a, b) => {
        const byGroup = weight[agentGroup(a)] - weight[agentGroup(b)];
        if (byGroup !== 0) return byGroup;
        return time(b.updatedAt) - time(a.updatedAt);
    });
}

export function groupAgents<T extends Pick<SubAgent, 'state' | 'question' | 'updatedAt'>>(agents: ReadonlyArray<T>): Record<AgentGroup, T[]> {
    const groups: Record<AgentGroup, T[]> = { waiting: [], active: [], done: [] };
    for (const agent of sortAgents(agents)) groups[agentGroup(agent)].push(agent);
    return groups;
}

export interface AgentCounts {
    total: number;
    /** Anything still running or blocked; the live count in the panel header. */
    live: number;
    waiting: number;
    finished: number;
}

export function agentCounts(agents: ReadonlyArray<Pick<SubAgent, 'state' | 'question'>>): AgentCounts {
    let waiting = 0;
    let finished = 0;
    for (const agent of agents) {
        const group = agentGroup(agent);
        if (group === 'waiting') waiting += 1;
        else if (group === 'done') finished += 1;
    }
    return { total: agents.length, live: agents.length - finished, waiting, finished };
}

/** Poll while anything is still moving; stop as soon as every agent is terminal. */
export const hasLiveAgents = (agents: ReadonlyArray<Pick<SubAgent, 'state' | 'question'>>): boolean => agents.some((agent) => agentGroup(agent) !== 'done');

/** The state label with the person's part made explicit ("Waiting for your answer"). */
export function agentStateLabel(agent: Pick<SubAgent, 'state' | 'question'>): string {
    if (agentGroup(agent) === 'waiting') return agent.question?.trim() ? 'Waiting for your answer' : stateMeta({ state: agent.state }).label;
    return stateMeta({ state: agent.state }).label;
}

export type AgentTone = 'ok' | 'err' | 'warn' | 'info' | 'plain';

export function agentTone(agent: Pick<SubAgent, 'state' | 'question'>): AgentTone {
    if (agentGroup(agent) === 'waiting') return 'warn';
    const tone = stateMeta({ state: agent.state }).tone;
    return tone === 'accent' ? 'info' : tone;
}

export const agentPulse = (agent: Pick<SubAgent, 'state' | 'question'>): boolean => agentGroup(agent) === 'active';

const ACTIVITY_LABELS: Array<[RegExp, string]> = [
    [/^job\.running$/, 'Started working'],
    [/^job\.queued$/, 'Queued'],
    [/^job\.starting$/, 'Starting the worker'],
    [/^job\.input_provided$/, 'Got your answer'],
    [/^job\.message_received$/, 'Got your message'],
    [/^agent\.turn\.started$/, 'Working on it'],
    [/^agent\.turn\.completed$/, 'Finished a turn'],
    [/^agent\.reasoning$/, 'Thinking'],
    [/^agent\.questions$/, 'Asked a question'],
    [/^agent\.tool\./, 'Used a tool'],
    [/^job\.validating$/, 'Checking the result'],
    [/^job\.publishing$/, 'Publishing the result'],
    [/^job\.succeeded$/, 'Finished'],
    [/^job\.failed$/, 'Failed'],
    [/^job\.cancelled$/, 'Cancelled'],
];

const oneLine = (text: string, max: number): string => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};

/** The last thing it did, in words; never the raw event name. */
export function agentActivity(agent: Pick<SubAgent, 'lastActivity'>): string {
    const activity = agent.lastActivity;
    const message = activity?.message?.trim();
    if (message) return oneLine(message, 160);
    if (!activity) return 'No activity yet';
    const match = ACTIVITY_LABELS.find(([pattern]) => pattern.test(activity.type));
    return match?.[1] ?? 'Activity';
}

/** Where it works: repository first, then project, then an honest "no project". */
export function agentPlace(agent: Pick<SubAgent, 'repository' | 'project'>): string {
    return agent.repository?.trim() || agent.project?.trim() || 'No project';
}

/** Start age and, once it has stopped, how long it ran; both relative to `now` so a live card keeps ticking. */
export function agentTiming(agent: Pick<SubAgent, 'createdAt' | 'updatedAt' | 'state' | 'question'>, now = Date.now()): { age: string; elapsed: string } {
    const started = time(agent.createdAt);
    const ended = agentGroup(agent) === 'done' ? time(agent.updatedAt) : now;
    const elapsedMs = started ? Math.max(0, (ended || now) - started) : null;
    return { age: relativeTime(agent.createdAt, now), elapsed: duration(elapsedMs) };
}

/** The first lines of a finished answer, flattened for a card. */
export function agentSummaryExcerpt(agent: Pick<SubAgent, 'summary'>, max = 220): string | null {
    const summary = agent.summary?.trim();
    return summary ? oneLine(summary, max) : null;
}

/** A compact card in the thread: only the live work and what just finished, never the whole history. */
export interface InlineAgentCard {
    jobId: string;
    title: string;
    group: AgentGroup;
    stateLabel: string;
    activity: string;
    place: string;
    tone: AgentTone;
    pulse: boolean;
    href: string;
    question: string | null;
    /** The first lines of the answer, once it finished. */
    summary: string | null;
    updatedAt: string;
}

export const INLINE_AGENT_LIMIT = 4;
/** A finished agent stays in the thread for this long, so its result is not lost the moment it ends. */
export const INLINE_AGENT_FINISHED_MS = 15 * 60_000;

/**
 * What the conversation shows inline: blocked and running agents first, plus agents that finished recently.
 * Finished cards fall off after a while; the limit is a ceiling, not a promise to show every live agent.
 */
export function inlineAgentCards(
    agents: ReadonlyArray<SubAgent>,
    options: { now?: number; limit?: number; finishedWithinMs?: number } = {},
): InlineAgentCard[] {
    const now = options.now ?? Date.now();
    const limit = Math.max(1, options.limit ?? INLINE_AGENT_LIMIT);
    const finishedWithin = options.finishedWithinMs ?? INLINE_AGENT_FINISHED_MS;
    return sortAgents(agents)
        .filter((agent) => agentGroup(agent) !== 'done' || Math.max(0, now - time(agent.updatedAt)) <= finishedWithin)
        .slice(0, limit)
        .map((agent) => ({
            jobId: agent.jobId,
            title: agent.title,
            group: agentGroup(agent),
            stateLabel: agentStateLabel(agent),
            activity: agentActivity(agent),
            place: agentPlace(agent),
            tone: agentTone(agent),
            pulse: agentPulse(agent),
            href: agent.href,
            question: agent.question?.trim() || null,
            summary: agentSummaryExcerpt(agent),
            updatedAt: agent.updatedAt,
        }));
}

/** One Kanban column: the same groups the rail uses, with a hint for the empty state. */
export interface AgentBoardColumn<T> {
    key: AgentGroup;
    label: string;
    hint: string;
    agents: T[];
}

const BOARD_HINTS: Record<AgentGroup, string> = {
    waiting: 'Needs an answer from you.',
    active: 'Running now.',
    done: 'Finished; kept for reference.',
};

export function agentBoardColumns<T extends Pick<SubAgent, 'state' | 'question' | 'updatedAt'>>(agents: ReadonlyArray<T>): Array<AgentBoardColumn<T>> {
    const groups = groupAgents(agents);
    return AGENT_GROUPS.map((entry) => ({ key: entry.key, label: entry.label, hint: BOARD_HINTS[entry.key], agents: groups[entry.key] }));
}

export type AgentTextKind = 'message' | 'answer';

/** Why a message or an answer cannot be sent, or null. Mirrors the contract's bounds. */
export function validateAgentText(text: string): string | null {
    const value = text.trim();
    if (!value) return 'Write something first.';
    if (value.length > MAX_AGENT_TEXT) return `Keep it under ${MAX_AGENT_TEXT.toLocaleString('en')} characters.`;
    return null;
}

export interface AgentStartInput {
    instruction: string;
    title?: string | undefined;
    project?: string | undefined;
    repository?: string | undefined;
}

export interface AgentStartErrors {
    instruction?: string;
    title?: string;
    project?: string;
    repository?: string;
}

const placeError = (value: string | undefined, label: string): string | undefined => {
    const text = value?.trim() ?? '';
    return text.length > MAX_AGENT_PLACE ? `Keep the ${label} under ${MAX_AGENT_PLACE} characters.` : undefined;
};

/** Why a new sub-agent cannot start, per field; null when the form is ready. Empty optional fields are fine. */
export function validateAgentStart(input: AgentStartInput): AgentStartErrors | null {
    const errors: AgentStartErrors = {};
    const instruction = input.instruction.trim();
    if (!instruction) errors.instruction = 'Describe what the sub-agent should do.';
    else if (instruction.length > MAX_AGENT_INSTRUCTION) errors.instruction = `Keep the instruction under ${MAX_AGENT_INSTRUCTION.toLocaleString('en')} characters.`;
    const title = input.title?.trim() ?? '';
    if (title && title.length < 3) errors.title = 'Give the title at least 3 characters.';
    else if (title.length > MAX_AGENT_TITLE) errors.title = `Keep the title under ${MAX_AGENT_TITLE} characters.`;
    const project = placeError(input.project, 'project');
    if (project) errors.project = project;
    const repository = placeError(input.repository, 'repository');
    if (repository) errors.repository = repository;
    return Object.keys(errors).length ? errors : null;
}
