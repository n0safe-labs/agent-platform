import { describe, expect, it } from 'vitest';
import { detectRegression, rollingWindows, windowMetrics, type WindowSample } from './regression';

const sample = (success: boolean, costUsd = 0.1, durationMs = 1_000, stuck = false): WindowSample => ({ success, costUsd, durationMs, stuck });
const window = (success: boolean, count = 20): WindowSample[] => Array.from({ length: count }, () => sample(success));

describe('windowMetrics', () => {
    it('measures a window', () => {
        expect(windowMetrics([sample(true), sample(false, 0.3, 3_000, true)])).toEqual({ jobs: 2, successRate: 0.5, avgCostUsd: 0.2, p95LatencyMs: 3_000, stuckRate: 0.5 });
    });
});

describe('detectRegression', () => {
    it('does not alert on too few samples', () => {
        const report = detectRegression(window(true, 3), window(false, 3), { minSamples: 10 });
        expect(report).toMatchObject({ insufficientData: true, alerts: [] });
    });

    it('alerts when success drops, cost rises, latency rises and jobs stick', () => {
        const report = detectRegression(window(true, 20), window(false, 20).map(() => sample(false, 0.4, 4_000, true)), { minSamples: 10 });
        expect(report.insufficientData).toBe(false);
        expect(report.alerts.map((alert) => alert.kind).sort()).toEqual(['cost-increase', 'latency-increase', 'stuck-rate-increase', 'success-rate-drop']);
        expect(report.alerts.every((alert) => alert.severity === 'critical')).toBe(true);
    });

    it('ignores changes inside the tolerance', () => {
        const baseline = Array.from({ length: 20 }, () => sample(true, 0.1, 1_000));
        const current = Array.from({ length: 20 }, () => sample(true, 0.11, 1_050));
        expect(detectRegression(baseline, current, { minSamples: 10, costIncrease: 0.25, latencyIncrease: 0.25 }).alerts).toEqual([]);
    });

    it('treats a zero baseline as an infinite relative increase', () => {
        const baseline = Array.from({ length: 20 }, () => sample(true, 0, 1_000));
        const current = Array.from({ length: 20 }, () => sample(true, 0.2, 1_000));
        expect(detectRegression(baseline, current, { minSamples: 10 }).alerts[0]).toMatchObject({ kind: 'cost-increase', percentChange: null });
    });
});

describe('rollingWindows', () => {
    it('takes the newest two windows and drops older samples', () => {
        const windows = rollingWindows([1, 2, 3, 4, 5, 6], 2);
        expect(windows).toEqual({ baseline: [3, 4], current: [5, 6] });
    });
});
