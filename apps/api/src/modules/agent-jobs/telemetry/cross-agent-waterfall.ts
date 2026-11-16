/**
 * One trace over a parent job and its sub-agents. Each run becomes a lane and one root span; its model and tool
 * events hang under that root, so the existing waterfall owns ordering, gaps, concurrency and depth. Pure: no I/O.
 */

import { buildWaterfall, type Waterfall, type WaterfallEvent, type WaterfallTurn } from './waterfall';

export interface TraceEvent {
    seq?: number;
    type: string;
    /** ISO timestamp or epoch milliseconds. */
    at: string | number;
    endAt?: string | number;
    durationMs?: number;
    label?: string;
    payload?: Record<string, unknown> | null;
}

export interface TraceRun {
    jobId: string;
    parentJobId?: string | null;
    label?: string;
    role?: string;
    state?: string;
    startTime: string | number;
    endTime?: string | number;
    events?: readonly TraceEvent[];
}

export interface TraceAgent {
    jobId: string;
    label: string;
    role: string | null;
    state: string | null;
    parentJobId: string | null;
    start: number;
    end: number;
    durationMs: number;
    spanCount: number;
}

export interface CrossAgentTrace {
    rootJobId: string;
    start: number;
    end: number;
    durationMs: number;
    agents: TraceAgent[];
    waterfall: Waterfall;
    errors: number;
}

const MAX_EVENTS_PER_RUN = 400;
const SPAN_EVENT = /(^|\.)(span|tool|turn|model|reasoning|checkpoint|retry)(\.|$)/i;
const IGNORED_EVENT = /(delta|message_received|parent_message|stream|heartbeat)/i;

const time = (value: string | number | undefined, label: string): number => {
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
        return value;
    }
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    throw new TypeError(`${label} must be an ISO timestamp or epoch milliseconds`);
};

const optionalTime = (value: string | number | undefined, label: string): number | undefined =>
    value === undefined ? undefined : time(value, label);

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

const eventKind = (event: TraceEvent): 'model' | 'tool' | 'gate' | 'worker' | 'phase' => {
    const payloadKind = text(event.payload?.kind);
    if (payloadKind === 'model' || payloadKind === 'tool' || payloadKind === 'gate' || payloadKind === 'worker' || payloadKind === 'phase') return payloadKind;
    if (/tool/i.test(event.type)) return 'tool';
    if (/model|llm|turn/i.test(event.type)) return 'model';
    return 'phase';
};

/** The tool or span name, without leaking a whole payload into the label. */
const eventName = (event: TraceEvent): string => {
    const attributes = event.payload?.attributes;
    const tool =
        attributes && typeof attributes === 'object'
            ? text((attributes as Record<string, unknown>).toolName) ?? text((attributes as Record<string, unknown>).name)
            : null;
    return event.label ?? text(event.payload?.name) ?? tool ?? event.type;
};

const durationOf = (event: TraceEvent): number | undefined => {
    const raw = event.payload?.durationMs;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
};

/**
 * The runs must include the parent chain; a run whose parent is absent is treated as a root. Missing or malformed times
 * throw, because a silently shifted timeline would be worse than a refusal.
 */
export const buildCrossAgentTrace = (runs: readonly TraceRun[], now = Date.now()): CrossAgentTrace => {
    if (!Array.isArray(runs)) throw new TypeError('runs must be an array');
    if (!runs.length) throw new RangeError('a trace needs at least one run');
    const ids = new Set<string>();
    for (const run of runs) {
        if (!run || typeof run !== 'object') throw new TypeError('each run must be an object');
        if (!run.jobId || ids.has(run.jobId)) throw new RangeError(`duplicate or empty run id "${String(run.jobId)}"`);
        ids.add(run.jobId);
    }
    const byId = new Map(runs.map((run) => [run.jobId, run] as const));
    const root = runs.find((run) => !run.parentJobId || !byId.has(run.parentJobId)) ?? runs[0];

    const turns: WaterfallTurn[] = [];
    const events: WaterfallEvent[] = [];
    const agents: TraceAgent[] = [];

    for (const run of runs) {
        const start = time(run.startTime, `run "${run.jobId}" startTime`);
        const recordedEnd = optionalTime(run.endTime, `run "${run.jobId}" endTime`);
        const end = recordedEnd ?? now;
        if (end < start) throw new RangeError(`run "${run.jobId}" ends before it starts`);
        const rootId = `job:${run.jobId}`;
        turns.push({
            id: rootId,
            name: run.label ?? run.jobId,
            kind: 'worker',
            lane: run.jobId,
            ...(run.parentJobId && byId.has(run.parentJobId) ? { parentId: `job:${run.parentJobId}` } : {}),
            startTime: start,
            ...(recordedEnd === undefined ? {} : { endTime: recordedEnd }),
            ...(recordedEnd === undefined ? {} : { status: run.state === 'FAILED' || run.state === 'TIMED_OUT' ? ('error' as const) : ('ok' as const) }),
        });

        let spanCount = 1;
        const runEvents = [...(run.events ?? [])]
            .filter((event: TraceEvent) => SPAN_EVENT.test(event.type) && !IGNORED_EVENT.test(event.type))
            .slice(-MAX_EVENTS_PER_RUN);
        runEvents.forEach((event: TraceEvent, index: number) => {
            const at = time(event.at, `run "${run.jobId}" event ${index} at`);
            const endAt = optionalTime(event.endAt, `run "${run.jobId}" event ${index} endAt`);
            const durationMs = durationOf(event);
            const id = `${run.jobId}:${event.seq ?? index}`;
            const kind = eventKind(event);
            events.push({
                id,
                type: kind === 'phase' ? event.type : `${kind}.${event.type}`,
                label: eventName(event),
                lane: run.jobId,
                parentId: rootId,
                at,
                ...(endAt === undefined ? {} : { endAt }),
                ...(durationMs === undefined || endAt !== undefined ? {} : { durationMs }),
            });
            spanCount += 1;
        });

        agents.push({
            jobId: run.jobId,
            label: run.label ?? run.jobId,
            role: run.role ?? null,
            state: run.state ?? null,
            parentJobId: run.parentJobId ?? null,
            start,
            end,
            durationMs: end - start,
            spanCount,
        });
    }

    const waterfall = buildWaterfall({ turns, events });
    const errors = waterfall.spans.filter((span) => span.status === 'error').length;
    return {
        rootJobId: root.jobId,
        start: waterfall.start,
        end: waterfall.end,
        durationMs: waterfall.durationMs,
        agents: agents.sort((left, right) => left.start - right.start || left.jobId.localeCompare(right.jobId)),
        waterfall,
        errors,
    };
};

/** `kind` is kept beside the span so the UI can colour model and tool work without re-parsing the event type. */
export const spanKindOf = (span: { id: string; name: string }): string => eventKind({ type: span.name, at: 0 });
