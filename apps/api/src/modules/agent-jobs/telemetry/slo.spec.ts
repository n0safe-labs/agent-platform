import { describe, expect, it } from 'vitest';
import { evaluateSlo, sloMetrics, SloMonitor } from './slo';

const sample = (success: boolean, durationMs = 1_000, costUsd = 0.1, stuck = false) => ({ success, durationMs, costUsd, stuck });

describe('sloMetrics', () => {
    it('computes success, p95 latency, average cost and stuck rate', () => {
        expect(sloMetrics([sample(true), sample(false), sample(true, 5_000, 0.3, true)])).toEqual({
            jobs: 3,
            successRate: 2 / 3,
            p95LatencyMs: 5_000,
            avgCostUsd: 0.5 / 3,
            stuckRate: 1 / 3,
        });
        expect(sloMetrics([])).toMatchObject({ jobs: 0, successRate: 0, p95LatencyMs: 0 });
    });
});

describe('evaluateSlo', () => {
    it('passes when every target holds', () => {
        const evaluation = evaluateSlo('proj', [sample(true), sample(true)], { successRate: 0.9, p95LatencyMs: 2_000, avgCostUsd: 0.2, stuckRate: 0 });
        expect(evaluation).toMatchObject({ ok: true, breaches: [] });
    });

    it('breaches success, latency, cost and stuck targets with severity', () => {
        const evaluation = evaluateSlo('proj', [sample(false, 10_000, 1, true)], { successRate: 0.9, p95LatencyMs: 1_000, avgCostUsd: 0.5, stuckRate: 0, criticalFactor: 2 }, 42);
        expect(evaluation.breaches.map((breach) => breach.metric).sort()).toEqual(['avg-cost', 'p95-latency', 'stuck-rate', 'success-rate']);
        expect(evaluation.breaches.every((breach) => breach.severity === 'critical')).toBe(true);
        expect(evaluation.breaches.every((breach) => breach.at === 42)).toBe(true);
    });

    it('raises nothing on an empty window', () => {
        expect(evaluateSlo('proj', [], { successRate: 1, p95LatencyMs: 1, avgCostUsd: 0.01, stuckRate: 0 }).ok).toBe(true);
    });
});

describe('SloMonitor', () => {
    it('emits a breach once and again only after it clears', () => {
        const seen: string[] = [];
        const monitor = new SloMonitor((breach) => seen.push(`${breach.metric}:${breach.severity}`));
        monitor.setTargets('proj', { successRate: 0.9 });
        monitor.evaluate('proj', [sample(false)]);
        monitor.evaluate('proj', [sample(false)]);
        expect(seen).toEqual(['success-rate:critical']);
        monitor.evaluate('proj', [sample(true)]);
        monitor.evaluate('proj', [sample(false)]);
        expect(seen).toHaveLength(2);
    });

    it('ignores projects without targets', () => {
        const monitor = new SloMonitor(() => { throw new Error('must not fire'); });
        expect(monitor.evaluate('proj', [sample(false)]).breaches).toEqual([]);
    });
});
