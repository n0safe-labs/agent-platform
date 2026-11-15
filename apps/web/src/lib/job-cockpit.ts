import { duration } from './format';
import { itemDomId, phaseOf, toolDomId, toolFailedPart } from './job-view';
import type { JobEvent, Session, SessionTurn, TranscriptItem } from './session';
import { describeTool } from './tool-view';

/**
 * Pure view-models for the job cockpit: the waterfall of turns, calls, waits and phases, the transcript minimap,
 * the checkpoint scrubber, the agent tree and the background dock. Nothing here touches React or the clock unless
 * a caller passes the time, so all of it is tested.
 */

export type CockpitTone = 'ok' | 'err' | 'warn' | 'info' | 'plain';

const timeOf = (iso: string | null | undefined): number | null => {
    if (!iso) return null;
    const value = Date.parse(iso);
    return Number.isFinite(value) ? value : null;
};

const shortDuration = (ms: number): string => (ms < 1000 ? `${Math.max(1, Math.round(ms))}ms` : duration(ms));

const oneLine = (text: string, max: number): string => text.replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- waterfall

export type WaterfallSpan = {
    id: string;
    kind: 'turn' | 'tool' | 'wait' | 'phase';
    label: string;
    /** Hover text: what happened, from when to when, for how long. */
    detail: string;
    start: number;
    end: number;
    tone: CockpitTone;
    domId?: string;
};

export type WaterfallRow = { id: string; kind: WaterfallSpan['kind']; label: string; spans: WaterfallSpan[] };

export type Waterfall = { start: number; end: number; total: number; rows: WaterfallRow[] };

export type WaterfallOptions = {
    /** The clock for running spans and a trailing wait; pass it in tests. */
    now?: number;
    live?: boolean;
    /** Gaps shorter than this are scheduling noise, not a wait. */
    minWaitMs?: number;
};

const turnAnchor = (turns: readonly SessionTurn[], items: readonly TranscriptItem[], index: number): string | undefined => {
    const turn = turns[index];
    const start = timeOf(turn.startedAt);
    if (start === null) return undefined;
    const end = timeOf(turn.endedAt);
    const item = items.find((entry) => {
        const at = timeOf(entry.at);
        return at !== null && at >= start && (end === null || at <= end);
    });
    return item ? itemDomId(item) : undefined;
};

const packToolRows = (spans: WaterfallSpan[]): WaterfallRow[] => {
    const rows: WaterfallSpan[][] = [];
    for (const span of [...spans].sort((a, b) => a.start - b.start || a.end - b.end)) {
        const row = rows.find((entries) => (entries[entries.length - 1]?.end ?? Number.NEGATIVE_INFINITY) <= span.start);
        if (row) row.push(span);
        else rows.push([span]);
    }
    return rows.map((entries, index) => ({ id: `tools-${index}`, kind: 'tool', label: index === 0 ? 'Tools' : '', spans: entries }));
};

/**
 * The session as a horizontal timeline. Model turns and tool calls carry their real span; the gaps between turns
 * are waits (the agent waiting for a person, an approval or a slow host); phase notices are instant markers.
 * Tool calls are packed into as many rows as needed so overlapping calls never hide each other.
 */
export function buildWaterfall(session: Pick<Session, 'turns' | 'items'>, options: WaterfallOptions = {}): Waterfall | null {
    const now = options.now ?? Date.now();
    const live = options.live ?? false;
    const minWait = options.minWaitMs ?? 1000;

    const turns: WaterfallSpan[] = [];
    const tools: WaterfallSpan[] = [];
    const waits: WaterfallSpan[] = [];
    const phases: WaterfallSpan[] = [];

    session.turns.forEach((turn, index) => {
        const start = timeOf(turn.startedAt);
        if (start === null) return;
        const end = timeOf(turn.endedAt) ?? (live ? Math.max(start, now) : start);
        const text = turn.parts.find((part) => part.kind === 'text' && part.text.trim());
        const domId = turnAnchor(session.turns, session.items, index);
        turns.push({
            id: `turn-${turn.id}`,
            kind: 'turn',
            label: `Turn ${index + 1}`,
            detail: `${index + 1}. ${shortDuration(Math.max(0, end - start))}${text && text.kind === 'text' ? ` · ${oneLine(text.text, 120)}` : ''}`,
            start,
            end,
            tone: 'info',
            ...(domId ? { domId } : {}),
        });

        for (const part of turn.parts) {
            if (part.kind !== 'tool') continue;
            const started = timeOf(part.startedAt);
            if (started === null) continue;
            const ended = timeOf(part.endedAt) ?? (part.status === 'running' && live ? Math.max(started, now) : started);
            const view = describeTool(part);
            const failed = toolFailedPart(part);
            const target = view.target ? ` ${view.target}` : '';
            tools.push({
                id: `tool-${part.id}`,
                kind: 'tool',
                label: `${view.verb}${target}`,
                detail: `${view.verb}${target} · ${failed ? 'failed' : part.status} · ${shortDuration(Math.max(0, ended - started))}`,
                start: started,
                end: ended,
                tone: failed ? 'err' : part.status === 'running' ? 'info' : 'ok',
                domId: toolDomId(part.id),
            });
        }
    });

    const ordered = [...turns].sort((a, b) => a.start - b.start || a.end - b.end);
    for (let index = 1; index < ordered.length; index += 1) {
        const previous = ordered[index - 1];
        const next = ordered[index];
        const gap = next.start - previous.end;
        if (gap >= minWait) {
            waits.push({
                id: `wait-${index}`,
                kind: 'wait',
                label: shortDuration(gap),
                detail: `Waited ${shortDuration(gap)} between ${previous.label.toLowerCase()} and ${next.label.toLowerCase()}`,
                start: previous.end,
                end: next.start,
                tone: 'plain',
            });
        }
    }
    const last = ordered.at(-1);
    if (live && last && now - last.end >= minWait) {
        waits.push({
            id: 'wait-live',
            kind: 'wait',
            label: 'now',
            detail: `Waiting ${shortDuration(now - last.end)} since ${last.label.toLowerCase()}`,
            start: last.end,
            end: now,
            tone: 'plain',
        });
    }

    for (const item of session.items) {
        if (item.kind !== 'notice') continue;
        const phase = phaseOf(item.event);
        const at = timeOf(item.at);
        if (!phase || at === null) continue;
        phases.push({
            id: `phase-${item.key}`,
            kind: 'phase',
            label: phase.label,
            detail: `${phase.label}${item.message ? ` · ${oneLine(item.message, 160)}` : ''}`,
            start: at,
            end: at,
            tone: phase.tone,
            domId: itemDomId(item),
        });
    }

    const all = [...turns, ...tools, ...waits, ...phases];
    if (!all.length) return null;
    const start = Math.min(...all.map((span) => span.start));
    const end = Math.max(...all.map((span) => span.end));
    const rows: WaterfallRow[] = [];
    if (turns.length) rows.push({ id: 'turns', kind: 'turn', label: 'Turns', spans: [...turns].sort((a, b) => a.start - b.start) });
    rows.push(...packToolRows(tools));
    if (waits.length) rows.push({ id: 'waits', kind: 'wait', label: 'Waits', spans: [...waits].sort((a, b) => a.start - b.start) });
    if (phases.length) rows.push({ id: 'phases', kind: 'phase', label: 'Phases', spans: [...phases].sort((a, b) => a.start - b.start) });
    return { start, end, total: Math.max(1, end - start), rows };
}

// ---------------------------------------------------------------- minimap

export type MinimapKind = 'error' | 'phase' | 'question' | 'artifact';

export type MinimapMarker = {
    id: string;
    kind: MinimapKind;
    label: string;
    domId: string;
    /** 0 at the top of the transcript, 1 at its bottom. */
    position: number;
};

/** The few places worth marking on a thin map of the transcript: failures, phase changes, questions and cards. */
export function minimapMarkers(items: readonly TranscriptItem[]): MinimapMarker[] {
    if (!items.length) return [];
    const markers: MinimapMarker[] = [];
    items.forEach((item, index) => {
        const position = items.length === 1 ? 0 : index / (items.length - 1);
        const domId = itemDomId(item);
        if (item.kind === 'tool' && toolFailedPart(item.tool)) {
            const view = describeTool(item.tool);
            markers.push({ id: `error-${domId}`, kind: 'error', label: `Failed: ${view.verb}${view.target ? ` ${view.target}` : ''}`, domId, position });
        } else if (item.kind === 'notice' && item.tone === 'err') {
            markers.push({ id: `error-${domId}`, kind: 'error', label: `Error: ${item.title}`, domId, position });
        } else if (item.kind === 'notice' && phaseOf(item.event)) {
            markers.push({ id: `phase-${domId}`, kind: 'phase', label: phaseOf(item.event)!.label, domId, position });
        } else if (item.kind === 'questions') {
            markers.push({ id: `question-${domId}`, kind: 'question', label: `Question: ${oneLine(item.questions[0] ?? 'The agent asked for information', 90)}`, domId, position });
        } else if (item.kind === 'present') {
            markers.push({ id: `artifact-${domId}`, kind: 'artifact', label: `Card: ${item.card.title || 'the agent showed a card'}`, domId, position });
        }
    });
    return markers;
}

// ---------------------------------------------------------------- checkpoints

export type CheckpointKind = 'turn' | 'tool' | 'phase' | 'question' | 'artifact' | 'error';

export type Checkpoint = {
    id: string;
    kind: CheckpointKind;
    label: string;
    detail: string | null;
    at: string;
    domId: string;
    tone: CockpitTone;
};

const inTurn = (turn: SessionTurn, at: number): boolean => {
    const start = timeOf(turn.startedAt);
    const end = timeOf(turn.endedAt);
    return start !== null && at >= start && (end === null || at <= end);
};

/**
 * The steps a person jumps between: each turn (anchored at its first message), each tool call, each phase change,
 * each question and each card. Errors are their own kind, so they read red in the scrubber.
 */
export function transcriptCheckpoints(session: Pick<Session, 'items' | 'turns'>): Checkpoint[] {
    const anchors = new Map<string, number>();
    session.turns.forEach((turn, index) => {
        const item = session.items.find((entry) => entry.kind === 'text' && inTurn(turn, timeOf(entry.at) ?? Number.NaN));
        if (item && !anchors.has(item.key)) anchors.set(item.key, index);
    });

    const checkpoints: Checkpoint[] = [];
    for (const item of session.items) {
        const turnIndex = anchors.get(item.key);
        if (turnIndex !== undefined) {
            const turn = session.turns[turnIndex];
            const text = item.kind === 'text' ? item.text : '';
            checkpoints.push({
                id: `turn-${turn.id}`,
                kind: 'turn',
                label: `Turn ${turnIndex + 1}`,
                detail: text ? oneLine(text, 160) : null,
                at: turn.startedAt,
                domId: itemDomId(item),
                tone: 'info',
            });
        }
        if (item.kind === 'tool') {
            const view = describeTool(item.tool);
            const failed = toolFailedPart(item.tool);
            checkpoints.push({
                id: `step-${item.tool.id}`,
                kind: failed ? 'error' : 'tool',
                label: `${view.verb}${view.target ? ` ${view.target}` : ''}`,
                detail: failed ? 'Failed or denied' : item.tool.durationMs !== undefined ? shortDuration(item.tool.durationMs) : item.tool.status === 'running' ? 'Running' : null,
                at: item.at,
                domId: itemDomId(item),
                tone: failed ? 'err' : item.tool.status === 'running' ? 'info' : 'plain',
            });
        } else if (item.kind === 'notice') {
            const phase = phaseOf(item.event);
            if (phase) {
                checkpoints.push({ id: `phase-${item.key}`, kind: 'phase', label: phase.label, detail: item.message ? oneLine(item.message, 160) : null, at: item.at, domId: itemDomId(item), tone: phase.tone });
            } else if (item.tone === 'err') {
                checkpoints.push({ id: `error-${item.key}`, kind: 'error', label: item.title, detail: item.message ? oneLine(item.message, 160) : null, at: item.at, domId: itemDomId(item), tone: 'err' });
            }
        } else if (item.kind === 'questions') {
            checkpoints.push({ id: `question-${item.key}`, kind: 'question', label: 'The agent asked for information', detail: oneLine(item.questions.join(' '), 160), at: item.at, domId: itemDomId(item), tone: 'warn' });
        } else if (item.kind === 'present') {
            checkpoints.push({ id: `card-${item.key}`, kind: 'artifact', label: item.card.title || 'Card', detail: item.card.body ? oneLine(item.card.body, 160) : null, at: item.at, domId: itemDomId(item), tone: 'info' });
        }
    }
    return checkpoints;
}

// ---------------------------------------------------------------- agent tree

export type TreeJob = { id: string; issueTitle: string | null; sourceRef: string; state: string; role?: string | null; createdAt?: string | null };

export type AgentTreeNode = { id: string; title: string; state: string; role: string | null; kind: 'parent' | 'current' | 'child' };

export type AgentTreeEdge = { id: string; from: string; to: string; kind: 'spawn' | 'update' | 'message'; label: string; at: string; count: number };

export type AgentTree = { nodes: AgentTreeNode[]; edges: AgentTreeEdge[] };

const treeEvent = (event: Pick<JobEvent, 'id' | 'type' | 'payload' | 'createdAt' | 'message'>) => {
    const payload = event.payload ?? {};
    const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
    return { payload, str };
};

/**
 * The parent, this job and its children, with the links the event payloads prove: spawns, status updates, and
 * messages (agent-to-agent, child-to-parent and parent-to-child). Edges only connect known nodes.
 */
export function buildAgentTree(input: {
    job: TreeJob;
    parent: TreeJob | null;
    children: readonly TreeJob[];
    events: ReadonlyArray<Pick<JobEvent, 'id' | 'type' | 'payload' | 'createdAt' | 'message'>>;
}): AgentTree {
    const node = (entry: TreeJob, kind: AgentTreeNode['kind']): AgentTreeNode => ({
        id: entry.id,
        title: entry.issueTitle ?? entry.sourceRef,
        state: entry.state,
        role: entry.role ?? null,
        kind,
    });
    const nodes = [...(input.parent ? [node(input.parent, 'parent')] : []), node(input.job, 'current'), ...input.children.map((child) => node(child, 'child'))];
    const known = new Set(nodes.map((entry) => entry.id));
    const edges = new Map<string, AgentTreeEdge>();

    const add = (from: string, to: string, kind: AgentTreeEdge['kind'], label: string, at: string, merge: 'count' | 'latest' = 'count') => {
        if (from === to || !known.has(from) || !known.has(to)) return;
        const id = `${from}|${to}|${kind}`;
        const existing = edges.get(id);
        if (!existing) {
            edges.set(id, { id, from, to, kind, label, at, count: 1 });
            return;
        }
        if (kind === 'spawn' || (merge === 'latest' && at >= existing.at)) {
            existing.label = label;
            if (at >= existing.at) existing.at = at;
            return;
        }
        existing.count += 1;
        if (at >= existing.at) {
            existing.at = at;
            existing.label = label;
        }
    };

    if (input.parent) add(input.parent.id, input.job.id, 'spawn', 'sub-agent', input.job.createdAt ?? input.parent.createdAt ?? '');
    for (const child of input.children) add(input.job.id, child.id, 'spawn', 'spawned', child.createdAt ?? '');

    for (const event of input.events) {
        const { payload, str } = treeEvent(event);
        if (event.type === 'job.sub_agent_spawned') {
            const childId = str(payload.childJobId);
            if (childId) add(input.job.id, childId, 'spawn', event.message ?? 'spawned', event.createdAt);
        } else if (event.type === 'job.sub_agent_update') {
            const childId = str(payload.childJobId);
            if (childId) add(childId, input.job.id, 'update', event.message ?? 'Updated', event.createdAt);
        } else if (event.type === 'agent.message_sent') {
            const to = str(payload.to);
            if (to) add(input.job.id, to, 'message', event.message ?? 'Message', event.createdAt);
        } else if (event.type === 'agent.message_received') {
            const from = str(payload.fromJobId);
            if (from) add(from, input.job.id, 'message', event.message ?? 'Message', event.createdAt);
        } else if (event.type === 'agent.parent_message_sent') {
            const parentId = str(payload.parentJobId);
            if (parentId) add(input.job.id, parentId, 'message', event.message ?? 'Message', event.createdAt);
        }
    }

    return { nodes, edges: [...edges.values()] };
}

// ---------------------------------------------------------------- background dock

export type ChildUpdate = { childId: string; kind: 'spawn' | 'update' | 'message'; message: string; at: string };

/** The latest thing that happened to each child, from the parent's own events. Newest event wins. */
export function latestChildUpdates(events: ReadonlyArray<Pick<JobEvent, 'type' | 'payload' | 'createdAt' | 'message'>>): Record<string, ChildUpdate> {
    const updates: Record<string, ChildUpdate> = {};
    for (const event of events) {
        const payload = event.payload ?? {};
        const childId = typeof payload.childJobId === 'string' ? payload.childJobId : typeof payload.fromJobId === 'string' ? payload.fromJobId : event.type === 'agent.message_sent' && typeof payload.to === 'string' && payload.to !== 'all' ? payload.to : null;
        if (!childId) continue;
        const kind: ChildUpdate['kind'] | null =
            event.type === 'job.sub_agent_spawned' ? 'spawn' : event.type === 'job.sub_agent_update' ? 'update' : event.type === 'agent.message_received' || event.type === 'agent.message_sent' ? 'message' : null;
        if (!kind) continue;
        const previous = updates[childId];
        if (previous && Date.parse(previous.at) > Date.parse(event.createdAt)) continue;
        updates[childId] = { childId, kind, message: event.message ?? (kind === 'spawn' ? 'Sub-agent started' : 'Update'), at: event.createdAt };
    }
    return updates;
}
