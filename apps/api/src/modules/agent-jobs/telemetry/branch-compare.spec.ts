import { describe, expect, it } from 'vitest';
import { compareBranchOutcomes } from './branch-compare';

const base = { jobId: 'base', state: 'FAILED', durationMs: 10_000, costUsd: 0.5, failureKind: 'timeout' };

describe('compareBranchOutcomes', () => {
    it('calls a branch that now succeeds an improvement', () => {
        const comparison = compareBranchOutcomes(base, { jobId: 'branch', state: 'SUCCEEDED', durationMs: 8_000, costUsd: 0.3 });
        expect(comparison.verdict).toBe('improved');
        expect(comparison.success).toEqual({ base: false, branch: true });
        expect(comparison.durationDeltaMs).toBe(-2_000);
        expect(comparison.changes[0]).toMatch(/succeeded where the original did not/);
    });

    it('regresses when a successful original now fails', () => {
        expect(compareBranchOutcomes({ ...base, state: 'SUCCEEDED', failureKind: null }, { jobId: 'branch', state: 'FAILED' }).verdict).toBe('regressed');
    });

    it('compares cost and duration among successful runs', () => {
        const original = { jobId: 'base', state: 'SUCCEEDED', durationMs: 10_000, costUsd: 0.5 };
        expect(compareBranchOutcomes(original, { jobId: 'cheaper', state: 'SUCCEEDED', durationMs: 10_000, costUsd: 0.2 }).verdict).toBe('improved');
        expect(compareBranchOutcomes(original, { jobId: 'slower', state: 'SUCCEEDED', durationMs: 20_000, costUsd: 0.5 }).verdict).toBe('regressed');
        expect(compareBranchOutcomes(original, { jobId: 'mixed', state: 'SUCCEEDED', durationMs: 20_000, costUsd: 0.2 }).verdict).toBe('mixed');
        expect(compareBranchOutcomes(original, { jobId: 'same', state: 'SUCCEEDED', durationMs: 10_000, costUsd: 0.5 }).verdict).toBe('same');
    });

    it('is inconclusive while the branch is still running', () => {
        const comparison = compareBranchOutcomes(base, { jobId: 'branch', state: 'RUNNING' });
        expect(comparison.verdict).toBe('inconclusive');
        expect(comparison.changes).toContain('The branch has not finished yet.');
        expect(comparison.costDeltaUsd).toBeNull();
    });

    it('requires ids', () => {
        expect(() => compareBranchOutcomes({ jobId: '', state: 'FAILED' }, { jobId: 'x', state: 'FAILED' })).toThrow(TypeError);
    });
});
