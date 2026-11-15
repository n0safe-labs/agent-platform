import type { JobEvent } from './session';

/**
 * Pure view-models for the time-travel debugger: the event cursor, playback speed, the per-step snapshot and the diff
 * between two steps, checkpoint-to-event lookup, local annotations and the JSON repro bundle. No React and no clock
 * unless a caller passes one, so all of it is tested.
 */

export const SPEEDS = [0.5, 1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** A cursor that never leaves the event list. An empty list has no cursor (0). */
export function clampIndex(index: number, count: number): number {
    if (count <= 0) return 0;
    return clamp(Number.isFinite(index) ? Math.trunc(index) : 0, 0, count - 1);
}

/** Move the cursor by `delta` steps, clamped to the list (step-through does not wrap by accident). */
export function stepIndex(index: number, count: number, delta: number): number {
    return clampIndex(clampIndex(index, count) + delta, count);
}

/** Milliseconds between automatic steps at a playback speed. */
export function playbackDelay(speed: number): number {
    return Math.round(1000 / (Number.isFinite(speed) && speed > 0 ? speed : 1));
}

// ---------------------------------------------------------------- snapshots

export type SnapshotEntry = { key: string; label: string; detail: string };
export type RunSnapshot = { files: SnapshotEntry[]; tools: SnapshotEntry[]; state: SnapshotEntry[]; decisions: SnapshotEntry[] };
export type DiffChange = 'added' | 'removed' | 'changed';
export type DiffRow = { key: string; label: string; change: DiffChange; before: string | null; after: string | null };
export type SnapshotDiff = { files: DiffRow[]; tools: DiffRow[]; state: DiffRow[]; decisions: DiffRow[]; counts: Record<keyof RunSnapshot, number> };

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const whole = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const oneLine = (value: string, max: number): string => value.replace(/\s+/g, ' ').trim().slice(0, max);

const fileEntries = (payload: Record<string, unknown> | null): SnapshotEntry[] => {
    const main = text(payload?.repository);
    const entries: SnapshotEntry[] = [];
    const add = (repository: string, files: unknown) => {
        if (!Array.isArray(files)) return;
        for (const entry of files) {
            const file = record(entry);
            const path = text(file?.path);
            if (!path) continue;
            const status = file?.status === 'added' || file?.status === 'deleted' ? file.status : 'modified';
            const additions = whole(file?.additions);
            const deletions = whole(file?.deletions);
            entries.push({
                key: `${repository}\u0000${path}`,
                label: path,
                detail: `${repository || 'unknown repo'} · ${status}${file?.binary === true ? ' · binary' : ` · +${additions} −${deletions}`}`,
            });
        }
    };
    add(main, payload?.files);
    if (Array.isArray(payload?.others)) {
        for (const other of payload.others) {
            const entry = record(other);
            add(text(entry?.repository), entry?.files);
        }
    }
    return entries;
};

const TOOL_START = 'agent.tool.started';
const TOOL_END = 'agent.tool.completed';
const TOOL_CONFIRM = 'agent.tool.confirmation';

const DECISION_TYPES = new Set([
    'agent.approval_denied',
    'agent.questions',
    'agent.spawn_refused',
    'agent.access_requested',
    'agent.environment_requested',
    'agent.capability_requested',
    'agent.message_refused',
    'agent.comment_refused',
    'job.input_provided',
    'job.access_decided',
    'job.capability_decided',
    'job.paused',
    'job.resumed',
    'job.cancelled',
    'job.steered',
    'job.replayed',
    'job.retried',
    TOOL_CONFIRM,
]);

const decisionLabel = (type: string): string =>
    type
        .replace(/^agent\./, '')
        .replace(/^job\./, '')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (char) => char.toUpperCase());

/** What one step left behind: changed files, tool calls, state transitions and decisions, all from event metadata. */
export function buildSnapshot(events: readonly JobEvent[], index: number): RunSnapshot {
    const files = new Map<string, SnapshotEntry>();
    const tools = new Map<string, SnapshotEntry>();
    const state: SnapshotEntry[] = [];
    const decisions: SnapshotEntry[] = [];
    if (!events.length || index < 0) return { files: [], tools: [], state, decisions };
    const upto = clampIndex(index, events.length);

    for (let at = 0; at <= upto; at += 1) {
        const event = events[at];
        if (!event) continue;
        const payload = event.payload;
        if (event.type === 'publication.changes') {
            for (const entry of fileEntries(payload)) files.set(entry.key, entry);
        } else if (event.type === TOOL_START) {
            const id = text(payload?.toolCallId);
            if (!id) continue;
            const name = text(payload?.toolName) || text(payload?.name) || 'tool';
            const input = oneLine(text(payload?.input), 100);
            tools.set(id, { key: `tool:${id}`, label: `${name} #${id.slice(0, 8)}`, detail: `running${input ? ` · ${input}` : ''}` });
        } else if (event.type === TOOL_END) {
            const id = text(payload?.toolCallId);
            if (!id) continue;
            const existing = tools.get(id);
            if (!existing) {
                tools.set(id, { key: `tool:${id}`, label: `tool #${id.slice(0, 8)}`, detail: payload?.isError === true ? 'error' : 'done' });
                continue;
            }
            const status = payload?.isError === true ? 'error' : 'done';
            const output = oneLine(text(payload?.output), 100);
            const input = existing.detail.includes(' · ') ? existing.detail.slice(existing.detail.indexOf(' · ')) : '';
            tools.set(id, { ...existing, detail: `${status}${input}${output ? ` · out ${output}` : ''}` });
        } else if (event.type === TOOL_CONFIRM) {
            const id = text(payload?.toolCallId);
            const existing = id ? tools.get(id) : undefined;
            if (id && existing) tools.set(id, { ...existing, detail: payload?.approved === true ? 'approved' : 'denied' });
        }

        const nextState = text(payload?.state);
        if (nextState) {
            const previous = Array.isArray(payload?.previous) ? payload.previous.filter((entry): entry is string => typeof entry === 'string').join('|') : '';
            state.push({
                key: `state:${event.seq}`,
                label: `→ ${nextState}`,
                detail: previous ? `from ${previous}${event.message ? ` · ${oneLine(event.message, 100)}` : ''}` : oneLine(event.message ?? event.type, 140),
            });
        }
        if (DECISION_TYPES.has(event.type)) {
            const detail =
                event.type === TOOL_CONFIRM
                    ? `${payload?.approved === true ? 'approved' : 'denied'} tool ${text(payload?.toolCallId).slice(0, 8) || 'call'}`
                    : oneLine(event.message ?? (text(payload?.decision) || event.type), 160);
            decisions.push({ key: `decision:${event.seq}`, label: decisionLabel(event.type), detail });
        }
    }
    return { files: [...files.values()], tools: [...tools.values()], state, decisions };
}

const diffCategory = (before: readonly SnapshotEntry[], after: readonly SnapshotEntry[]): DiffRow[] => {
    const previous = new Map(before.map((entry) => [entry.key, entry]));
    const current = new Map(after.map((entry) => [entry.key, entry]));
    const rows: DiffRow[] = [];
    for (const entry of after) {
        const old = previous.get(entry.key);
        if (!old) rows.push({ key: entry.key, label: entry.label, change: 'added', before: null, after: entry.detail });
        else if (old.detail !== entry.detail) rows.push({ key: entry.key, label: entry.label, change: 'changed', before: old.detail, after: entry.detail });
    }
    for (const entry of before) {
        if (!current.has(entry.key)) rows.push({ key: entry.key, label: entry.label, change: 'removed', before: entry.detail, after: null });
    }
    return rows;
};

/** What changed between two steps, in four honest categories. Untouched entries never appear. */
export function diffSnapshots(before: RunSnapshot, after: RunSnapshot): SnapshotDiff {
    const files = diffCategory(before.files, after.files);
    const tools = diffCategory(before.tools, after.tools);
    const state = diffCategory(before.state, after.state);
    const decisions = diffCategory(before.decisions, after.decisions);
    return { files, tools, state, decisions, counts: { files: files.length, tools: tools.length, state: state.length, decisions: decisions.length } };
}

export function diffBetween(events: readonly JobEvent[], from: number, to: number): SnapshotDiff {
    return diffSnapshots(buildSnapshot(events, from), buildSnapshot(events, to));
}

// ---------------------------------------------------------------- checkpoints

export type CheckpointLike = { step: number; state: Record<string, unknown>; createdAt: string };

/**
 * Where a stored checkpoint points in the event list: an explicit sequence in its metadata, the tool call it names,
 * else the closest event at or before its timestamp. Null when the events cannot place it.
 */
export function checkpointEventIndex(checkpoint: CheckpointLike, events: readonly JobEvent[]): number | null {
    if (!events.length) return null;
    const seq = whole(checkpoint.state?.seq);
    if (seq > 0) {
        const found = events.findIndex((event) => event.seq === seq);
        if (found >= 0) return found;
    }
    const toolId = text(checkpoint.state?.toolCallId) || text(checkpoint.state?.toolId);
    if (toolId) {
        const found = events.findIndex((event) => text(event.payload?.toolCallId) === toolId);
        if (found >= 0) return found;
    }
    const at = Date.parse(checkpoint.createdAt);
    if (Number.isFinite(at)) {
        for (let index = events.length - 1; index >= 0; index -= 1) {
            const time = Date.parse(events[index]?.createdAt ?? '');
            if (Number.isFinite(time) && time <= at) return index;
        }
        return 0;
    }
    return Number.isInteger(checkpoint.step) && checkpoint.step >= 0 ? clampIndex(checkpoint.step, events.length) : null;
}

// ---------------------------------------------------------------- annotations

export type Annotation = { id: string; index: number; eventId: string; label: string; note: string; createdAt: string };

const annotation = (value: unknown): Annotation | null => {
    const entry = record(value);
    if (!entry) return null;
    const index = whole(entry.index);
    if (!Number.isInteger(index) || index < 0) return null;
    return {
        id: text(entry.id) || `a-${index}`,
        index,
        eventId: text(entry.eventId),
        label: text(entry.label) || `Event ${index + 1}`,
        note: text(entry.note),
        createdAt: text(entry.createdAt),
    };
};

/** Bookmarks are local to this browser; a corrupt or older value must not break the page. */
export function parseAnnotations(raw: string | null): Annotation[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.map(annotation).filter((entry): entry is Annotation => entry !== null);
    } catch {
        return [];
    }
}

export function serializeAnnotations(annotations: readonly Annotation[]): string {
    return JSON.stringify(annotations);
}

// ---------------------------------------------------------------- repro bundle

export type ReproJob = {
    id: string;
    state: string;
    role: string;
    trigger: string;
    repositoryFullName: string;
    sourcePlugin: string;
    sourceScope: string;
    sourceRef: string;
    issueNumber: number;
    issueTitle: string | null;
    baseRef: string | null;
    baseSha: string | null;
    branchName: string | null;
    agentProvider: string | null;
    agentModel: string | null;
    workerRuntime: string | null;
    timeoutSeconds: number;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    failureKind: string | null;
    failureMessage: string | null;
    pullRequestUrl: string | null;
    prompt: string | null;
};

export const REPRO_LIMITATIONS = [
    'Checkpoints are metadata only: this build records ids, hashes and counters, not workspace file contents, and the worker cannot restore them.',
    'A replay starts a new job from the same task and policy. It does not restore files, tool output or the previous workspace.',
    'There is no deterministic clock and no model/tool cassette in this build; a local harness must provide both.',
    'Changed files below come from publication.changes event metadata. File contents and diffs are not included.',
] as const;

export type ReproBundleInput = {
    job: ReproJob;
    /** The repository policy snapshot that governed the run, when one is configured. */
    policy: unknown;
    events: readonly JobEvent[];
    /** Highest sequence the server has, even when the page only loaded the newest page of events. */
    lastSeq: number;
    checkpoints: readonly CheckpointLike[];
    annotations: readonly Annotation[];
    from: number;
    to: number;
    task?: string | null;
};

const taskFromEvents = (events: readonly JobEvent[]): string | null => {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event?.type === 'agent.prompt') {
            const prompt = text(event.payload?.prompt);
            if (prompt.trim()) return prompt;
        }
    }
    return null;
};

/** Everything needed to retry or debug a run, as one JSON-serializable object. Metadata only, never invented. */
export function buildReproBundle(input: ReproBundleInput, exportedAt = new Date().toISOString()) {
    const { job, policy, events, lastSeq, checkpoints, annotations, from, to } = input;
    const firstSeq = events[0]?.seq ?? null;
    const loadedLastSeq = events.at(-1)?.seq ?? 0;
    return {
        format: 'agent-platform.repro',
        version: 1,
        exportedAt,
        job,
        task: input.task ?? job.prompt ?? taskFromEvents(events),
        policy: policy ?? null,
        events,
        eventsMeta: {
            loaded: events.length,
            firstSeq,
            lastSeq: Math.max(lastSeq, loadedLastSeq),
            /** The page loads the newest tail; older events may exist on the server but were not exported. */
            truncated: events.length === 0 ? lastSeq > 0 : firstSeq !== null && firstSeq > 1,
        },
        checkpoints,
        annotations,
        artifacts: {
            fromIndex: from,
            toIndex: to,
            from: events[from] ?? null,
            to: events[to] ?? null,
            snapshots: { from: buildSnapshot(events, from), to: buildSnapshot(events, to) },
            diff: diffBetween(events, from, to),
        },
        limitations: REPRO_LIMITATIONS,
    };
}

/** Shell block for a person who will run the replay elsewhere. The env names are a harness contract, not a worker feature. */
export function replayInstructions(input: { jobId: string; bundleName: string; apiBaseUrl: string; checkpointsSupported: boolean; deterministicClock: boolean }): string {
    const { jobId, bundleName, apiBaseUrl, checkpointsSupported, deterministicClock } = input;
    return [
        '# 1. Save the downloaded bundle, then point the harness contract at it.',
        `export AGENT_REPLAY_JOB_ID='${jobId}'`,
        `export AGENT_REPLAY_BUNDLE='./${bundleName}'`,
        'export AGENT_REPLAY_CASSETTE="$AGENT_REPLAY_BUNDLE"',
        "export AGENT_CHECKPOINT_DIR='./checkpoints'",
        '',
        '# 2. Ask the server to replay the task and policy (a NEW job; no filesystem restore).',
        `curl -sS -X POST '${apiBaseUrl}/agent-jobs/replay' \\`,
        "  -H 'content-type: application/json' \\",
        `  --data '{"jobId":"${jobId}"}'`,
        '',
        '# 3. This build cannot replay deterministically yet.',
        `#    checkpoints supported: ${checkpointsSupported ? 'yes (metadata only, not restorable)' : 'no'}`,
        `#    deterministicClock: ${deterministicClock ? 'yes' : 'no (no test clock, no model/tool cassette)'}`,
        '#    AGENT_REPLAY_CASSETTE and AGENT_CHECKPOINT_DIR are read by a local harness, not by this worker.',
    ].join('\n');
}
