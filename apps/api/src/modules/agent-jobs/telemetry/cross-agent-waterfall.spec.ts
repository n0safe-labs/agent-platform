import { describe, expect, it } from 'vitest';
import { buildCrossAgentTrace } from './cross-agent-waterfall';

const iso = (ms: number): string => new Date(ms).toISOString();

describe('buildCrossAgentTrace', () => {
    const runs = [
        {
            jobId: 'parent',
            state: 'SUCCEEDED',
            startTime: iso(0),
            endTime: iso(1_000),
            events: [
                { seq: 1, type: 'agent.tool.call', at: iso(100), durationMs: 200, payload: { attributes: { toolName: 'read' } } },
                { seq: 2, type: 'agent.turn.delta', at: iso(400) },
            ],
        },
        {
            jobId: 'child',
            parentJobId: 'parent',
            state: 'SUCCEEDED',
            startTime: iso(200),
            endTime: iso(700),
            events: [{ seq: 1, type: 'agent.span', at: iso(300), durationMs: 100, payload: { kind: 'model', name: 'gpt' } }],
        },
    ];

    it('puts the parent and the sub-agent on one timeline with one lane each', () => {
        const trace = buildCrossAgentTrace(runs, 2_000);
        expect(trace.rootJobId).toBe('parent');
        expect(trace.start).toBe(0);
        expect(trace.end).toBe(1_000);
        expect(trace.agents.map((agent) => agent.jobId)).toEqual(['parent', 'child']);
        expect(trace.waterfall.lanes.map((lane) => lane.id)).toEqual(['parent', 'child']);
        expect(trace.waterfall.spans.find((span) => span.id === 'job:child')?.depth).toBe(1);
        expect(trace.waterfall.spans.find((span) => span.id === 'job:parent')?.depth).toBe(0);
        expect(trace.waterfall.maxConcurrency).toBe(2);
        expect(trace.waterfall.retryCount).toBe(0);
    });

    it('keeps tool and model spans and drops streaming noise', () => {
        const trace = buildCrossAgentTrace(runs, 2_000);
        const spans = trace.waterfall.spans;
        expect(spans.some((span) => span.kind === 'tool' && span.name === 'read')).toBe(true);
        expect(spans.some((span) => span.kind === 'model' && span.name === 'gpt')).toBe(true);
        expect(spans.some((span) => span.id.includes('delta'))).toBe(false);
        expect(trace.agents[0].spanCount).toBe(2);
    });

    it('marks a failed run and counts its error spans', () => {
        const trace = buildCrossAgentTrace([{ jobId: 'solo', state: 'FAILED', startTime: 0, endTime: 10, events: [{ type: 'agent.tool.error', at: 5 }] }], 20);
        expect(trace.errors).toBeGreaterThan(0);
        expect(trace.waterfall.spans.find((span) => span.id === 'job:solo')?.status).toBe('error');
    });

    it('treats a run whose parent is absent as a root and rejects malformed input', () => {
        const trace = buildCrossAgentTrace([{ jobId: 'orphan', parentJobId: 'missing', startTime: 10, endTime: 20 }], 20);
        expect(trace.rootJobId).toBe('orphan');
        expect(trace.waterfall.spans[0].depth).toBe(0);
        expect(() => buildCrossAgentTrace([])).toThrow(RangeError);
        expect(() => buildCrossAgentTrace([{ jobId: 'a', startTime: 'not-a-date' }])).toThrow(TypeError);
        expect(() => buildCrossAgentTrace([{ jobId: 'a', startTime: 10, endTime: 5 }])).toThrow(RangeError);
    });
});
