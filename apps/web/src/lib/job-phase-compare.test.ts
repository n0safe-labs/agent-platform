import { describe, expect, it } from 'vitest';
import { analyzeRun, compareRuns } from './job-phase-compare';
import type { JobEvent } from './session';

const base = Date.parse('2026-01-01T10:00:00.000Z');
const at = (seconds: number) => new Date(base + seconds * 1000).toISOString();

const event = (seq: number, type: string, seconds: number, payload: Record<string, unknown> | null = null, level: 'debug' | 'info' | 'warn' | 'error' = 'info'): JobEvent => ({
    id: `e${seq}`,
    seq,
    type,
    level,
    message: null,
    payload,
    createdAt: at(seconds),
});

const leftEvents: JobEvent[] = [
    event(1, 'agent.context_provided', 0),
    event(2, 'agent.tool.started', 10, { toolName: 'read', toolCallId: 't1' }),
    event(3, 'job.validating', 30),
    event(4, 'agent.tool.started', 35, { toolName: 'test', toolCallId: 't2' }),
    event(5, 'job.publishing', 50),
    event(6, 'agent.tool.completed', 55, { toolName: 'test', toolCallId: 't2', isError: true }),
];

const rightEvents: JobEvent[] = [
    event(1, 'agent.context_provided', 0),
    event(2, 'job.validating', 60),
    event(3, 'job.publishing', 65),
];

describe('phase analysis', () => {
    it('splits a run by phase and attributes tool calls to the phase they ran in', () => {
        const run = analyzeRun(leftEvents, { endedAt: at(60) });
        expect(run.phases.map((phase) => ({ label: phase.label, seconds: phase.durationMs / 1000 }))).toEqual([
            { label: 'Context fetched', seconds: 30 },
            { label: 'Validating the result', seconds: 20 },
            { label: 'Publishing', seconds: 10 },
        ]);
        expect(run.phases.find((phase) => phase.label === 'Context fetched')?.toolCalls).toBe(1);
        expect(run.phases.find((phase) => phase.label === 'Publishing')?.toolErrors).toBe(1);
        expect(run.tools).toEqual([
            { name: 'read', calls: 1, errors: 0 },
            { name: 'test', calls: 1, errors: 1 },
        ]);
        expect(run.toolCalls).toBe(2);
        expect(run.totalMs).toBe(60_000);
    });

    it('falls back to one Run phase when no phase marker exists', () => {
        const run = analyzeRun([event(1, 'agent.tool.started', 0, { toolName: 'read' }), event(2, 'agent.tool.completed', 8, { toolName: 'read' })]);
        expect(run.phases).toEqual([{ label: 'Run', durationMs: 8000, toolCalls: 1, toolErrors: 0 }]);
    });

    it('ignores error-level events when naming a phase', () => {
        const run = analyzeRun([
            event(1, 'agent.context_provided', 0),
            event(2, 'job.validating', 30, null, 'error'),
            event(3, 'agent.tool.started', 40, { toolName: 'read' }),
        ]);
        expect(run.phases.map((phase) => phase.label)).toEqual(['Context fetched']);
    });
});

describe('phase comparison', () => {
    it('puts the slowest difference first and says which side was slower', () => {
        const comparison = compareRuns(analyzeRun(leftEvents, { endedAt: at(60) }), analyzeRun(rightEvents, { endedAt: at(70) }));
        expect(comparison.total).toEqual({ left: 60_000, right: 70_000, deltaMs: 10_000 });
        expect(comparison.slowest[0]).toMatchObject({ label: 'Context fetched', slower: 'right', leftMs: 30_000, rightMs: 60_000 });
        expect(comparison.slowest[1]).toMatchObject({ label: 'Validating the result', slower: 'left' });
        expect(comparison.toolCalls).toEqual({ left: 2, right: 0, delta: -2 });
        expect(comparison.tools.map((tool) => `${tool.name}:${tool.more}`)).toEqual(['read:left', 'test:left']);
    });

    it('leaves a phase only one run has without a delta', () => {
        const comparison = compareRuns(
            analyzeRun([event(1, 'workspace.seeded', 0), event(2, 'agent.turn.started', 5)], {}),
            analyzeRun([], {}),
        );
        expect(comparison.phases).toEqual([
            { label: 'Code checked out', leftMs: 5000, rightMs: null, deltaMs: null, leftCalls: 0, rightCalls: 0, slower: 'same' },
        ]);
        expect(comparison.slowest).toEqual([]);
    });
});
