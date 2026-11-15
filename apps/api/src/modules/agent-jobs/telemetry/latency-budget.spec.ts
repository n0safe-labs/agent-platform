import { describe, expect, it } from 'vitest';
import { evaluateLatencyBudgets } from './latency-budget';

const samples = [
    { durationMs: 100, phase: 'plan', tool: 'bash', model: 'm1' },
    { durationMs: 300, phase: 'plan', tool: 'bash', model: 'm2' },
    { durationMs: 50, phase: 'execute', tool: 'read', model: 'm1' },
];

describe('evaluateLatencyBudgets', () => {
    it('evaluates phase, tool and model groups and flags violations', () => {
        const report = evaluateLatencyBudgets(samples, {
            phase: { plan: 200, execute: 100 },
            tool: { bash: 250, read: 100 },
            model: { m1: 100, m2: 100 },
        });
        expect(report.groups.map((group) => `${group.dimension}:${group.key}`)).toEqual([
            'phase:execute',
            'phase:plan',
            'tool:bash',
            'tool:read',
            'model:m1',
            'model:m2',
        ]);
        const plan = report.groups.find((group) => group.dimension === 'phase' && group.key === 'plan')!;
        expect(plan).toMatchObject({
            samples: 2,
            violations: 1,
            violationRate: 0.5,
            p50Ms: 100,
            p95Ms: 300,
            maxMs: 300,
            budgetMs: 200,
            exceeded: true,
        });
        expect(report.violations.map((group) => `${group.dimension}:${group.key}`)).toEqual([
            'phase:plan',
            'tool:bash',
            'model:m2',
        ]);
        expect(report.ok).toBe(false);
    });

    it('passes when every sample is within budget', () => {
        const report = evaluateLatencyBudgets(samples, { default: 1_000 });
        expect(report.ok).toBe(true);
        expect(report.violations).toEqual([]);
        expect(report.groups.every((group) => group.budgetMs === 1_000)).toBe(true);
    });

    it('prefers key-specific budgets over the shared default', () => {
        const report = evaluateLatencyBudgets([{ durationMs: 150, phase: 'plan' }], {
            phase: { plan: 200 },
            default: 100,
        });
        expect(report.groups[0]).toMatchObject({ budgetMs: 200, exceeded: false });
    });

    it('treats a budget of zero as a strict ceiling', () => {
        const report = evaluateLatencyBudgets(
            [
                { durationMs: 0, phase: 'instant' },
                { durationMs: 1, phase: 'slow' },
            ],
            { default: 0 },
        );
        expect(report.groups.find((group) => group.key === 'instant')?.exceeded).toBe(false);
        expect(report.groups.find((group) => group.key === 'slow')?.exceeded).toBe(true);
    });

    it('leaves unconfigured groups unflagged', () => {
        const report = evaluateLatencyBudgets([{ durationMs: 10_000, tool: 'bash' }]);
        expect(report.groups[0]).toMatchObject({ budgetMs: null, exceeded: false });
        expect(report.ok).toBe(true);
    });

    it('handles empty samples', () => {
        expect(evaluateLatencyBudgets([], { default: 10 })).toEqual({ groups: [], violations: [], ok: true });
    });

    it('validates budgets and samples', () => {
        expect(() => evaluateLatencyBudgets(samples, { phase: { plan: -1 } })).toThrow(RangeError);
        expect(() => evaluateLatencyBudgets(samples, { default: Number.NaN })).toThrow(TypeError);
        expect(() => evaluateLatencyBudgets([{ durationMs: -1 }])).toThrow(RangeError);
        expect(() => evaluateLatencyBudgets([{ durationMs: 1, phase: ' ' }])).toThrow(TypeError);
    });
});
