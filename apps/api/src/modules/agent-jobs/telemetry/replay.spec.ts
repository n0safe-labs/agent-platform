import { describe, expect, it } from 'vitest';
import { TraceReplay } from './replay';
import type { Span } from './span';

const makeSpan = (spanId: string, startTime: number, endTime?: number): Span => ({
    traceId: 'trace',
    spanId,
    kind: 'phase',
    name: spanId,
    startTime,
    ...(endTime === undefined ? {} : { endTime }),
    attributes: {},
    status: 'ok',
    events: [],
});

const spans = [makeSpan('b', 20, 30), makeSpan('a', 10, 15), makeSpan('c', 10, 25)];

describe('TraceReplay', () => {
    it('orders spans by start time then span id', () => {
        const replay = new TraceReplay(spans);
        expect(replay.length).toBe(3);
        expect(replay.spans.map((span) => span.spanId)).toEqual(['a', 'c', 'b']);
        expect(replay.index).toBe(0);
        expect(replay.current?.spanId).toBe('a');
        expect(replay.atStart).toBe(true);
        expect(replay.atEnd).toBe(false);
    });

    it('steps forward and backward with clamped ends', () => {
        const replay = new TraceReplay(spans);
        expect(replay.next()?.spanId).toBe('c');
        expect(replay.next()?.spanId).toBe('b');
        expect(replay.atEnd).toBe(true);
        expect(replay.next()?.spanId).toBe('b');
        expect(replay.prev()?.spanId).toBe('c');
        expect(replay.prev()?.spanId).toBe('a');
        expect(replay.prev()?.spanId).toBe('a');
        expect(replay.atStart).toBe(true);
    });

    it('seeks to valid indexes and resets', () => {
        const replay = new TraceReplay(spans);
        expect(replay.seek(2)?.spanId).toBe('b');
        expect(replay.index).toBe(2);
        replay.reset();
        expect(replay.index).toBe(0);
        expect(() => replay.seek(-1)).toThrow(RangeError);
        expect(() => replay.seek(3)).toThrow(RangeError);
        expect(() => replay.seek(1.5)).toThrow(RangeError);
    });

    it('does not allow seeking or stepping an empty trace', () => {
        const replay = new TraceReplay([]);
        expect(replay.index).toBe(-1);
        expect(replay.current).toBeNull();
        expect(replay.atStart).toBe(true);
        expect(replay.atEnd).toBe(true);
        expect(replay.next()).toBeNull();
        expect(replay.prev()).toBeNull();
        expect(() => replay.seek(0)).toThrow(RangeError);
        expect(() => replay.annotate('nothing here')).toThrow(RangeError);
    });

    it('annotates the current span with an injected clock', () => {
        let now = 500;
        const replay = new TraceReplay(spans, { now: () => now++ });
        replay.next();
        const note = replay.annotate('model stalled');
        expect(note).toEqual({
            id: 'note-1',
            spanId: 'c',
            text: 'model stalled',
            at: 500,
            index: 1,
        });
        expect(replay.annotations).toEqual([note]);
    });

    it('returns annotation copies and filters by span', () => {
        const replay = new TraceReplay(spans, { now: () => 700 });
        const note = replay.annotate('start', { spanId: 'b' });
        note.text = 'mutated';
        expect(replay.annotations[0].text).toBe('start');
        expect(replay.annotationsFor('b')).toHaveLength(1);
        expect(replay.annotationsFor('a')).toEqual([]);
        expect(replay.annotationsFor('b')[0].index).toBe(2);
    });

    it('bounds annotations by dropping the oldest', () => {
        const replay = new TraceReplay(spans, { now: () => 1, maxAnnotations: 2 });
        replay.annotate('one');
        replay.annotate('two');
        replay.annotate('three');
        expect(replay.annotations.map((annotation) => annotation.id)).toEqual(['note-2', 'note-3']);
        expect(replay.droppedAnnotations).toBe(1);
        replay.clearAnnotations();
        expect(replay.annotations).toEqual([]);
        expect(replay.droppedAnnotations).toBe(1);
    });

    it('validates annotations and options', () => {
        const replay = new TraceReplay(spans, { now: () => 1 });
        expect(() => replay.annotate(' ')).toThrow(TypeError);
        expect(() => replay.annotate('x', { spanId: 'missing' })).toThrow(RangeError);
        expect(() => replay.annotate('x', { at: Number.NaN })).toThrow(TypeError);
        expect(() => new TraceReplay(spans, { maxAnnotations: 0 })).toThrow(RangeError);
    });

    it('does not expose its internal ordering for mutation', () => {
        const replay = new TraceReplay(spans);
        const exposed = replay.spans as Span[];
        exposed.push(makeSpan('z', 40));
        expect(replay.length).toBe(3);
        expect(replay.spans.map((span) => span.spanId)).toEqual(['a', 'c', 'b']);
    });
});
