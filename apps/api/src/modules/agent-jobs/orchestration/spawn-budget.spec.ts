import { describe, expect, it } from 'vitest';
import { budgetPool, budgetShortfall, orphanFinding, perChildBudget, remainingBudget, reserveBudget } from './spawn-budget';

describe('sub-agent budget', () => {
    it('derives a pool from the project limits when none is explicit', () => {
        expect(budgetPool(null, { maxSteps: 60, jobTimeoutSeconds: 1800 })).toEqual({ maxSteps: 60, maxMinutes: 30, maxCostUsd: null });
    });

    it('splits a pool across its child slots and never gives zero', () => {
        expect(perChildBudget({ maxSteps: 60, maxMinutes: 30, maxCostUsd: 6 }, 3)).toEqual({ maxSteps: 20, maxMinutes: 10, maxCostUsd: 2 });
        expect(perChildBudget({ maxSteps: 2, maxMinutes: 1, maxCostUsd: null }, 10)).toEqual({ maxSteps: 1, maxMinutes: 1, maxCostUsd: null });
    });

    it('subtracts reserved child budgets and refuses a spawn over the remainder', () => {
        const pool = { maxSteps: 10, maxMinutes: 10, maxCostUsd: 10 };
        const child = perChildBudget(pool, 3);
        const left = remainingBudget(pool, [child, child, child]);
        expect(left).toMatchObject({ maxSteps: 1, maxMinutes: 1 });
        expect(left.maxCostUsd ?? 0).toBeLessThan(1e-6);
        expect(budgetShortfall(left, child)).toContain('steps');
        expect(budgetShortfall(left, child)).toContain('min');
        expect(budgetShortfall(left, child)).toContain('$');
    });

    it('reserves only what was requested', () => {
        const left = reserveBudget({ maxSteps: 10, maxMinutes: 10, maxCostUsd: null }, { maxSteps: 4, maxMinutes: 2, maxCostUsd: 3 });
        expect(left).toEqual({ maxSteps: 6, maxMinutes: 8, maxCostUsd: null });
    });

    it('does not count children that never got a budget', () => {
        const pool = { maxSteps: 10, maxMinutes: 10, maxCostUsd: null };
        expect(remainingBudget(pool, [null])).toEqual(pool);
    });
});

describe('orphan detection', () => {
    const now = new Date('2026-11-16T12:00:00Z');
    const job = (overrides: Record<string, unknown> = {}) => ({
        id: 'child',
        state: 'RUNNING',
        parentJobId: 'parent',
        startedAt: new Date('2026-11-16T11:00:00Z'),
        createdAt: new Date('2026-11-16T10:00:00Z'),
        policySnapshot: { spawnBudget: { maxSteps: 10, maxMinutes: 15, maxCostUsd: null } },
        ...overrides,
    });

    it('flags a running child past its minute budget', () => {
        const finding = orphanFinding(job(), now);
        expect(finding?.reason).toContain('over its 15 min budget');
        expect(finding?.elapsedMinutes).toBe(60);
    });

    it('flags a queued child stuck since creation', () => {
        expect(orphanFinding(job({ state: 'QUEUED', startedAt: null }), now)?.reason).toContain('queued');
    });

    it('leaves a child inside its budget, without a parent or without a budget alone', () => {
        expect(orphanFinding(job({ startedAt: new Date('2026-11-16T11:50:00Z') }), now)).toBeNull();
        expect(orphanFinding(job({ parentJobId: null }), now)).toBeNull();
        expect(orphanFinding(job({ policySnapshot: null }), now)).toBeNull();
        expect(orphanFinding(job({ state: 'SUCCEEDED' }), now)).toBeNull();
    });
});
