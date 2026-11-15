import { describe, expect, it } from 'vitest';
import { SpanRecorder, SPAN_LIMITS, type SpanRecorderOptions } from './span';

const makeRecorder = (options: Partial<SpanRecorderOptions> = {}): SpanRecorder => {
    let time = 1_000;
    let seed = 0;
    return new SpanRecorder({
        now: () => time++,
        random: () => ((seed++ * 37) % 89) / 89,
        ...options,
    });
};

describe('SpanRecorder', () => {
    it('is deterministic with injected clock and random', () => {
        const first = makeRecorder();
        const second = makeRecorder();
        const left = first.startSpan({ name: 'run', kind: 'phase' });
        const right = second.startSpan({ name: 'run', kind: 'phase' });
        expect(left).toEqual(right);
        expect(left?.traceId).toMatch(/^[0-9a-f]{32}$/);
        expect(left?.spanId).toMatch(/^[0-9a-f]{16}$/);
        expect(left?.startTime).toBe(1_000);
        expect(left?.status).toBe('unset');
    });

    it('keeps ids unique even when random repeats', () => {
        const recorder = new SpanRecorder({ now: () => 5, random: () => 0.5 });
        const spans = [recorder.startSpan({ name: 'a', kind: 'phase' }), recorder.startSpan({ name: 'b', kind: 'phase' })];
        expect(spans.every((span) => span !== null)).toBe(true);
        expect(spans[0]?.spanId).not.toBe(spans[1]?.spanId);
        expect(spans[0]?.traceId).not.toBe(spans[1]?.traceId);
    });

    it('links child spans to the parent trace and parent id', () => {
        const recorder = makeRecorder();
        const root = recorder.startSpan({ name: 'run', kind: 'worker' });
        expect(root).not.toBeNull();
        const child = recorder.childSpan(root!.spanId, { name: 'model turn', kind: 'model' });
        expect(child?.traceId).toBe(root?.traceId);
        expect(child?.parentSpanId).toBe(root?.spanId);
        expect(recorder.forTrace(root!.traceId)).toHaveLength(2);
        expect(recorder.traceIds()).toEqual([root!.traceId]);
    });

    it('ends spans with the default ok status and applies end attributes', () => {
        const recorder = makeRecorder();
        const span = recorder.startSpan({ name: 'tool', kind: 'tool' });
        const ended = recorder.endSpan(span!.spanId, { endTime: 1_500, attributes: { result: 'ok' } });
        expect(ended?.endTime).toBe(1_500);
        expect(ended?.status).toBe('ok');
        expect(ended?.attributes.result).toBe('ok');
    });

    it('supports explicit error status and rejects invalid end times', () => {
        const recorder = makeRecorder();
        const span = recorder.startSpan({ name: 'gate', kind: 'gate' });
        expect(() => recorder.endSpan(span!.spanId, { endTime: 999 })).toThrow(RangeError);
        const other = recorder.startSpan({ name: 'gate', kind: 'gate' })!;
        expect(recorder.endSpan(other.spanId, { status: 'error' })?.status).toBe('error');
        expect(() => recorder.endSpan(other.spanId)).toThrow(/already ended/);
    });

    it('rejects unknown parents without an explicit trace id', () => {
        const recorder = makeRecorder();
        expect(() => recorder.startSpan({ name: 'orphan', kind: 'tool', parentSpanId: 'missing' })).toThrow(RangeError);
        const span = recorder.startSpan({
            name: 'external child',
            kind: 'tool',
            parentSpanId: 'missing',
            traceId: 'a'.repeat(32),
        });
        expect(span?.traceId).toBe('a'.repeat(32));
        expect(span?.parentSpanId).toBe('missing');
    });

    it('bounds spans and counts drops', () => {
        const recorder = makeRecorder({ maxSpans: 2 });
        expect(recorder.startSpan({ name: 'one', kind: 'phase' })).not.toBeNull();
        expect(recorder.startSpan({ name: 'two', kind: 'phase' })).not.toBeNull();
        expect(recorder.startSpan({ name: 'three', kind: 'phase' })).toBeNull();
        expect(recorder.size).toBe(2);
        expect(recorder.droppedSpans).toBe(1);
    });

    it('bounds attributes and events per span', () => {
        const recorder = makeRecorder({ maxAttributesPerSpan: 2, maxEventsPerSpan: 1 });
        const span = recorder.startSpan({
            name: 'bounded',
            kind: 'tool',
            attributes: { a: 1, b: 2, c: 3 },
        })!;
        expect(span.attributes).toEqual({ a: 1, b: 2 });
        expect(recorder.addEvent(span.spanId, 'first', { x: 1 }, 1_100)).toBe(true);
        expect(recorder.addEvent(span.spanId, 'second', {}, 1_200)).toBe(false);
        expect(span.events).toHaveLength(1);
        expect(recorder.addEvent('missing', 'nope')).toBe(false);
    });

    it('truncates long string attributes', () => {
        const recorder = makeRecorder();
        const span = recorder.startSpan({ name: 'long', kind: 'tool' });
        recorder.setAttribute(span!.spanId, 'payload', 'x'.repeat(2_000));
        expect(String(span!.attributes.payload)).toHaveLength(SPAN_LIMITS.maxAttributeLength);
    });

    it('exports a JSON snapshot that is isolated from live spans', () => {
        const recorder = makeRecorder();
        const span = recorder.startSpan({ name: 'run', kind: 'phase', attributes: { attempt: 1 } })!;
        recorder.addEvent(span.spanId, 'started', { nested: true }, 1_050);
        const snapshot = recorder.toJSON();
        expect(snapshot.spans).toHaveLength(1);
        expect(snapshot.droppedSpans).toBe(0);
        (snapshot.spans[0].attributes as Record<string, unknown>).attempt = 99;
        snapshot.spans[0].events[0].attributes.nested = false;
        expect(span.attributes.attempt).toBe(1);
        expect(span.events[0].attributes.nested).toBe(true);
        expect(JSON.parse(JSON.stringify(snapshot)).spans[0].name).toBe('run');
    });

    it('exports an OTLP-shaped payload without network access', () => {
        const recorder = new SpanRecorder({
            now: () => 1_000,
            random: () => 0.5,
            resource: { 'deployment.environment': 'test' },
        });
        const span = recorder.startSpan({
            name: 'queue job',
            kind: 'queue',
            attributes: { attempt: 2, ratio: 0.5, ok: true, missing: null, model: 'opus' },
        })!;
        recorder.addEvent(span.spanId, 'retry', { attempt: 1 }, 1_100);
        recorder.endSpan(span.spanId, { endTime: 1_200, status: 'error' });

        const payload = recorder.toOTLP();
        const otlp = payload.resourceSpans[0].scopeSpans[0].spans[0];
        expect(otlp.kind).toBe(4);
        expect(otlp.startTimeUnixNano).toBe('1000000000');
        expect(otlp.endTimeUnixNano).toBe('1200000000');
        expect(otlp.status.code).toBe(2);
        expect(otlp.events).toHaveLength(1);
        expect(otlp.events[0].timeUnixNano).toBe('1100000000');
        expect(otlp.attributes).toEqual(
            expect.arrayContaining([
                { key: 'attempt', value: { intValue: '2' } },
                { key: 'ratio', value: { doubleValue: 0.5 } },
                { key: 'ok', value: { boolValue: true } },
                { key: 'model', value: { stringValue: 'opus' } },
            ]),
        );
        expect(otlp.attributes.some((attribute) => attribute.key === 'missing')).toBe(false);
        const resourceKeys = payload.resourceSpans[0].resource.attributes.map((attribute) => attribute.key);
        expect(resourceKeys).toContain('deployment.environment');
        expect(resourceKeys).toContain('service.name');
    });

    it('rejects values outside the injectable random contract', () => {
        const recorder = new SpanRecorder({ random: () => 1 });
        expect(() => recorder.startSpan({ name: 'bad', kind: 'phase' })).toThrow(RangeError);
    });

    it('validates span input', () => {
        const recorder = makeRecorder();
        expect(() => recorder.startSpan({ name: ' ', kind: 'phase' })).toThrow(TypeError);
        expect(() => recorder.startSpan({ name: 'x', kind: 'nope' as never })).toThrow(TypeError);
    });
});
