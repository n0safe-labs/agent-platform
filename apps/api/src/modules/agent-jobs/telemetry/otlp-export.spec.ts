import { describe, expect, it } from 'vitest';
import type { Span } from './span';
import { OtlpExporter, spansToOtlp } from './otlp-export';

const span = (patch: Partial<Span> = {}): Span => ({
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    kind: 'tool',
    name: 'repo.read',
    startTime: 1_000,
    endTime: 1_250,
    attributes: { 'job.id': 'job-1', ok: true },
    status: 'ok',
    events: [],
    ...patch,
});

describe('spansToOtlp', () => {
    it('maps spans and events to the OTLP JSON shape', () => {
        const payload = spansToOtlp([span({ events: [{ name: 'retry', at: 1_100, attributes: { attempt: 2 } }] })], { serviceName: 'agent-platform', resource: { 'deployment.environment': 'test' } }) as {
            resourceSpans: Array<{ resource: { attributes: Array<{ key: string }> }; scopeSpans: Array<{ spans: Array<Record<string, unknown> & { events: Array<Record<string, unknown>> }> }> }>;
        };
        expect(payload.resourceSpans[0].resource.attributes.map((entry) => entry.key).sort()).toEqual(['deployment.environment', 'service.name']);
        const out = payload.resourceSpans[0].scopeSpans[0].spans[0];
        expect(out).toMatchObject({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'repo.read', kind: 3, startTimeUnixNano: '1000000000', endTimeUnixNano: '1250000000', status: { code: 1 } });
        expect(out.events[0]).toMatchObject({ name: 'retry', timeUnixNano: '1100000000' });
    });
});

describe('OtlpExporter', () => {
    const spans = Array.from({ length: 5 }, (_, index) => span({ spanId: `${index}`.padStart(16, 'c') }));

    it('previews the exact body without sending or showing header values', () => {
        let calls = 0;
        const exporter = new OtlpExporter({ endpoint: 'https://collector.test/v1/traces', headers: { authorization: 'Bearer top-secret' }, batchSize: 2 }, { fetch: async () => { calls += 1; return { ok: true, status: 200 }; } });
        const preview = exporter.preview(spans);
        expect(calls).toBe(0);
        expect(preview).toMatchObject({ url: 'https://collector.test/v1/traces', headerNames: ['authorization'], batches: 3 });
        expect(preview.body).toContain('repo.read');
        expect(JSON.stringify(preview)).not.toContain('top-secret');
    });

    it('batches, sends every span and retries a 500 with backoff', async () => {
        let attempts = 0;
        const waits: number[] = [];
        const exporter = new OtlpExporter(
            { endpoint: 'https://collector.test/v1/traces', batchSize: 2, maxRetries: 2, backoffMs: 10 },
            {
                sleep: async (ms) => { waits.push(ms); },
                fetch: async () => {
                    attempts += 1;
                    return { ok: attempts > 2, status: attempts > 2 ? 200 : 500 };
                },
            },
        );
        const result = await exporter.export(spans);
        expect(result).toMatchObject({ sent: 5, batches: 3, retries: 2, failures: 0 });
        expect(waits).toEqual([10, 20]);
    });

    it('does not retry a 4xx and reports the failed batch', async () => {
        let attempts = 0;
        const exporter = new OtlpExporter({ endpoint: 'https://collector.test/v1/traces', batchSize: 10, maxRetries: 3 }, { fetch: async () => { attempts += 1; return { ok: false, status: 401 }; } });
        const result = await exporter.export(spans);
        expect(attempts).toBe(1);
        expect(result).toMatchObject({ sent: 0, failures: 1, retries: 0, error: 'OTLP endpoint returned 401' });
    });
});
