/**
 * Pure run waterfall builder. Turns job turns and events into ordered spans, idle gaps, waits and retry markers.
 * Lanes are independent swimlanes; overlap detection and max concurrency use half-open intervals.
 */

import type { SpanKind } from './span';

export type WaterfallSpanKind = SpanKind | 'wait' | 'retry';
export type WaterfallStatus = 'ok' | 'error' | 'running';

export interface WaterfallTurn {
    id: string;
    name?: string;
    kind?: SpanKind;
    lane?: string;
    parentId?: string;
    startTime: number;
    endTime?: number;
    durationMs?: number;
    attempt?: number;
    status?: 'ok' | 'error';
}

export interface WaterfallEvent {
    id?: string;
    type: string;
    label?: string;
    lane?: string;
    parentId?: string;
    at: number;
    endAt?: number;
    durationMs?: number;
    attempt?: number;
}

export interface WaterfallInput {
    turns?: readonly WaterfallTurn[];
    events?: readonly WaterfallEvent[];
    startTime?: number;
    endTime?: number;
    minGapMs?: number;
}

export interface WaterfallSpan {
    id: string;
    name: string;
    kind: WaterfallSpanKind;
    lane: string;
    parentId?: string;
    start: number;
    end: number;
    durationMs: number;
    depth: number;
    attempt: number;
    status: WaterfallStatus;
    /** True when this span overlaps another span in the same lane. Cross-lane concurrency is reported by `maxConcurrency`. */
    parallel: boolean;
}

export interface WaterfallGap {
    id: string;
    lane: string;
    start: number;
    end: number;
    durationMs: number;
    afterSpanId?: string;
    beforeSpanId?: string;
}

export interface WaterfallLane {
    id: string;
    start: number;
    end: number;
    durationMs: number;
    spanIds: string[];
}

export interface Waterfall {
    start: number;
    end: number;
    durationMs: number;
    spans: WaterfallSpan[];
    gaps: WaterfallGap[];
    lanes: WaterfallLane[];
    totalGapMs: number;
    totalWaitMs: number;
    retryCount: number;
    maxConcurrency: number;
}

interface Draft {
    id: string;
    name: string;
    kind: WaterfallSpanKind;
    lane: string;
    laneExplicit: boolean;
    parentId?: string;
    start: number;
    end: number;
    attempt: number;
    status: WaterfallStatus;
}

const finite = (value: unknown, label: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
    return value;
};

const nonNegative = (value: unknown, label: string): number => {
    const result = finite(value, label);
    if (result < 0) throw new RangeError(`${label} must be non-negative`);
    return result;
};

const nonEmpty = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${label} must be a non-empty string`);
    return value.trim();
};

const resolveEnd = (start: number, end?: number, durationMs?: number, label = 'span'): number => {
    if (end !== undefined) {
        const result = finite(end, `${label} endTime`);
        if (result < start) throw new RangeError(`${label} endTime must not precede startTime`);
        return result;
    }
    if (durationMs !== undefined) return start + nonNegative(durationMs, `${label} durationMs`);
    return start;
};

const attemptValue = (value: number | undefined, label: string): number => {
    if (value === undefined) return 1;
    if (!Number.isInteger(value) || value < 1) throw new RangeError(`${label} attempt must be a positive integer`);
    return value;
};

const eventKind = (type: string, attempt: number): WaterfallSpanKind => {
    if (attempt > 1 || /retry/i.test(type)) return 'retry';
    if (/wait|queue|sleep|blocked/i.test(type)) return 'wait';
    if (/tool/i.test(type)) return 'tool';
    if (/model|turn|llm/i.test(type)) return 'model';
    if (/gate|check/i.test(type)) return 'gate';
    if (/worker|job/i.test(type)) return 'worker';
    return 'phase';
};

const buildDrafts = (input: WaterfallInput): Draft[] => {
    const turns = input.turns ?? [];
    const events = input.events ?? [];
    if (!Array.isArray(turns)) throw new TypeError('turns must be an array');
    if (!Array.isArray(events)) throw new TypeError('events must be an array');

    const ids = new Set<string>();
    const drafts: Draft[] = [];

    turns.forEach((turn, index) => {
        if (!turn || typeof turn !== 'object') throw new TypeError(`turn at index ${index} must be an object`);
        const id = nonEmpty(turn.id, `turn[${index}] id`);
        if (ids.has(id)) throw new RangeError(`duplicate span id "${id}"`);
        ids.add(id);
        const start = finite(turn.startTime, `turn "${id}" startTime`);
        const attempt = attemptValue(turn.attempt, `turn "${id}"`);
        const open = turn.endTime === undefined && turn.durationMs === undefined;
        drafts.push({
            id,
            name: turn.name === undefined ? id : nonEmpty(turn.name, `turn "${id}" name`),
            kind: attempt > 1 ? 'retry' : (turn.kind ?? 'phase'),
            lane: turn.lane === undefined ? 'main' : nonEmpty(turn.lane, `turn "${id}" lane`),
            laneExplicit: turn.lane !== undefined,
            ...(turn.parentId === undefined ? {} : { parentId: turn.parentId }),
            start,
            end: resolveEnd(start, turn.endTime, turn.durationMs, `turn "${id}"`),
            attempt,
            status: turn.status ?? (open ? 'running' : 'ok'),
        });
    });

    events.forEach((event, index) => {
        if (!event || typeof event !== 'object') throw new TypeError(`event at index ${index} must be an object`);
        const type = nonEmpty(event.type, `event[${index}] type`);
        const id = nonEmpty(event.id ?? `event-${index}-${type}`, `event[${index}] id`);
        if (ids.has(id)) throw new RangeError(`duplicate span id "${id}"`);
        ids.add(id);
        const start = finite(event.at, `event "${id}" at`);
        const attempt = attemptValue(event.attempt, `event "${id}"`);
        drafts.push({
            id,
            name: event.label === undefined ? type : nonEmpty(event.label, `event "${id}" label`),
            kind: eventKind(type, attempt),
            lane: event.lane === undefined ? 'main' : nonEmpty(event.lane, `event "${id}" lane`),
            laneExplicit: event.lane !== undefined,
            ...(event.parentId === undefined ? {} : { parentId: event.parentId }),
            start,
            end: resolveEnd(start, event.endAt, event.durationMs, `event "${id}"`),
            attempt,
            status: /(error|fail|abort|cancel)/i.test(type) ? 'error' : 'ok',
        });
    });

    return drafts;
};

const resolveLanes = (drafts: readonly Draft[], byId: ReadonlyMap<string, Draft>): void => {
    for (const draft of drafts) {
        const seen = new Set<string>();
        let current: Draft | undefined = draft;
        while (current && !current.laneExplicit && current.parentId !== undefined) {
            if (seen.has(current.id)) throw new RangeError(`parent cycle at span "${current.id}"`);
            seen.add(current.id);
            const parent: Draft | undefined = byId.get(current.parentId);
            if (!parent) break;
            if (parent.laneExplicit || parent.parentId === undefined) {
                draft.lane = parent.lane;
                draft.laneExplicit = true;
                break;
            }
            current = parent;
        }
    }
};

const resolveDepths = (drafts: readonly Draft[], byId: ReadonlyMap<string, Draft>): Map<string, number> => {
    const depths = new Map<string, number>();
    const visit = (draft: Draft, path: Set<string>): number => {
        const cached = depths.get(draft.id);
        if (cached !== undefined) return cached;
        if (path.has(draft.id)) throw new RangeError(`parent cycle at span "${draft.id}"`);
        path.add(draft.id);
        const parent = draft.parentId === undefined ? undefined : byId.get(draft.parentId);
        const depth = parent ? visit(parent, path) + 1 : 0;
        path.delete(draft.id);
        depths.set(draft.id, depth);
        return depth;
    };
    for (const draft of drafts) visit(draft, new Set());
    return depths;
};

interface Coverage {
    start: number;
    end: number;
    spanIds: string[];
}

const laneGaps = (
    lane: string,
    spans: readonly Draft[],
    bounds: { start: number; end: number },
    minGapMs: number,
): { gaps: WaterfallGap[]; coverage: Coverage[] } => {
    const intervals = spans
        .filter((span) => span.end > span.start)
        .map((span) => ({ start: Math.max(span.start, bounds.start), end: Math.min(span.end, bounds.end), id: span.id }))
        .filter((interval) => interval.end > interval.start)
        .sort((left, right) => left.start - right.start || left.end - right.end || left.id.localeCompare(right.id));

    const coverage: Coverage[] = [];
    for (const interval of intervals) {
        const current = coverage[coverage.length - 1];
        if (current && interval.start <= current.end) {
            current.end = Math.max(current.end, interval.end);
            current.spanIds.push(interval.id);
        } else {
            coverage.push({ start: interval.start, end: interval.end, spanIds: [interval.id] });
        }
    }

    const gaps: WaterfallGap[] = [];
    let cursor = bounds.start;
    let afterSpanId: string | undefined;
    let index = 0;
    for (const segment of coverage) {
        if (segment.start > cursor && segment.start - cursor >= minGapMs && segment.start > cursor) {
            gaps.push({
                id: `gap:${lane}:${index}`,
                lane,
                start: cursor,
                end: segment.start,
                durationMs: segment.start - cursor,
                ...(afterSpanId === undefined ? {} : { afterSpanId }),
                beforeSpanId: segment.spanIds[0],
            });
            index += 1;
        }
        cursor = Math.max(cursor, segment.end);
        afterSpanId = segment.spanIds[segment.spanIds.length - 1];
    }
    if (bounds.end > cursor && bounds.end - cursor >= minGapMs) {
        gaps.push({
            id: `gap:${lane}:${index}`,
            lane,
            start: cursor,
            end: bounds.end,
            durationMs: bounds.end - cursor,
            ...(afterSpanId === undefined ? {} : { afterSpanId }),
        });
    }
    return { gaps, coverage };
};

export const buildWaterfall = (input: WaterfallInput): Waterfall => {
    if (!input || typeof input !== 'object') throw new TypeError('waterfall input is required');
    const drafts = buildDrafts(input);
    const byId = new Map(drafts.map((draft) => [draft.id, draft]));
    resolveLanes(drafts, byId);
    const depths = resolveDepths(drafts, byId);

    const minGapMs = input.minGapMs === undefined ? 0 : nonNegative(input.minGapMs, 'minGapMs');

    const starts = drafts.map((draft) => draft.start);
    const start = input.startTime === undefined ? (starts.length === 0 ? 0 : Math.min(...starts)) : finite(input.startTime, 'startTime');
    const endCandidate =
        input.endTime === undefined ? (drafts.length === 0 ? start : Math.max(...drafts.map((draft) => draft.end))) : finite(input.endTime, 'endTime');
    if (endCandidate < start) throw new RangeError('endTime must not precede startTime');
    const end = endCandidate;

    const parallel = new Set<string>();
    const byLane = new Map<string, Draft[]>();
    for (const draft of drafts) {
        const bucket = byLane.get(draft.lane);
        if (bucket) bucket.push(draft);
        else byLane.set(draft.lane, [draft]);
    }

    for (const laneDrafts of byLane.values()) {
        const sorted = [...laneDrafts].sort(
            (left, right) => left.start - right.start || left.end - right.end || left.id.localeCompare(right.id),
        );
        let active: Draft[] = [];
        for (const draft of sorted) {
            if (draft.end <= draft.start) continue;
            active = active.filter((candidate) => candidate.end > draft.start);
            if (active.length > 0) {
                parallel.add(draft.id);
                for (const candidate of active) parallel.add(candidate.id);
            }
            active.push(draft);
        }
    }

    const points: { at: number; delta: number }[] = [];
    for (const draft of drafts) {
        if (draft.end <= draft.start) continue;
        points.push({ at: draft.start, delta: 1 }, { at: draft.end, delta: -1 });
    }
    points.sort((left, right) => left.at - right.at || left.delta - right.delta);
    let activeCount = 0;
    let maxConcurrency = 0;
    for (const point of points) {
        activeCount += point.delta;
        maxConcurrency = Math.max(maxConcurrency, activeCount);
    }

    const spans: WaterfallSpan[] = drafts.map((draft) => ({
        id: draft.id,
        name: draft.name,
        kind: draft.kind,
        lane: draft.lane,
        ...(draft.parentId === undefined ? {} : { parentId: draft.parentId }),
        start: draft.start,
        end: draft.end,
        durationMs: draft.end - draft.start,
        depth: depths.get(draft.id) ?? 0,
        attempt: draft.attempt,
        status: draft.status,
        parallel: parallel.has(draft.id),
    }));
    spans.sort((left, right) => left.start - right.start || left.lane.localeCompare(right.lane) || left.id.localeCompare(right.id));

    const gaps: WaterfallGap[] = [];
    for (const lane of [...byLane.keys()].sort()) {
        const laneDrafts = byLane.get(lane) ?? [];
        const laneBounds = {
            start: Math.max(start, Math.min(...laneDrafts.map((draft) => draft.start))),
            end: Math.min(end, Math.max(...laneDrafts.map((draft) => draft.end))),
        };
        if (laneBounds.end <= laneBounds.start) continue;
        gaps.push(...laneGaps(lane, laneDrafts, laneBounds, minGapMs).gaps);
    }
    gaps.sort((left, right) => left.start - right.start || left.lane.localeCompare(right.lane) || left.id.localeCompare(right.id));

    const lanes: WaterfallLane[] = [...byLane.entries()]
        .map(([id, laneDrafts]) => {
            const laneStart = Math.min(...laneDrafts.map((draft) => draft.start));
            const laneEnd = Math.max(...laneDrafts.map((draft) => draft.end));
            return {
                id,
                start: laneStart,
                end: laneEnd,
                durationMs: laneEnd - laneStart,
                spanIds: [...laneDrafts]
                    .sort((left, right) => left.start - right.start || left.id.localeCompare(right.id))
                    .map((draft) => draft.id),
            };
        })
        .sort((left, right) => left.start - right.start || left.id.localeCompare(right.id));

    return {
        start,
        end,
        durationMs: end - start,
        spans,
        gaps,
        lanes,
        totalGapMs: gaps.reduce((sum, gap) => sum + gap.durationMs, 0),
        totalWaitMs: spans.filter((span) => span.kind === 'wait').reduce((sum, span) => sum + span.durationMs, 0),
        retryCount: spans.filter((span) => span.kind === 'retry').length,
        maxConcurrency,
    };
};
