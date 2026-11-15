import { describe, expect, it } from 'vitest';
import { chooseWinner, planBestOfN, rankOutcomes, type AttemptOutcome } from './best-of-n';

describe('planBestOfN', () => {
    it('spreads attempts round-robin across candidates', () => {
        const plan = planBestOfN({
            attempts: 5,
            candidates: [
                { model: 'alpha', costPerAttempt: 1 },
                { model: 'beta', costPerAttempt: 2 },
            ],
        });
        expect(plan.attempts.map((attempt) => attempt.model)).toEqual(['alpha', 'beta', 'alpha', 'beta', 'alpha']);
        expect(plan.attempts.map((attempt) => attempt.attempt)).toEqual([0, 1, 2, 3, 4]);
        expect(plan.totalCost).toBe(7);
        expect(plan.unallocated).toBe(0);
        expect(plan.budget).toBeNull();
    });

    it('keeps choosing the cheapest candidate', () => {
        const plan = planBestOfN({
            attempts: 4,
            strategy: 'cheapest',
            candidates: [
                { model: 'expensive', costPerAttempt: 3 },
                { model: 'cheap', costPerAttempt: 1 },
                { model: 'middle', costPerAttempt: 2 },
            ],
        });
        expect(plan.attempts.map((attempt) => attempt.model)).toEqual(['cheap', 'cheap', 'cheap', 'cheap']);
        expect(plan.totalCost).toBe(4);
    });

    it('stops at the budget and reports unallocated attempts', () => {
        const plan = planBestOfN({
            attempts: 4,
            budget: 2.5,
            candidates: [{ model: 'only', costPerAttempt: 1 }],
        });
        expect(plan.attempts).toHaveLength(2);
        expect(plan.totalCost).toBe(2);
        expect(plan.unallocated).toBe(2);
        expect(plan.budget).toBe(2.5);
    });

    it('does not charge for zero-cost attempts even with a zero budget', () => {
        const plan = planBestOfN({ attempts: 3, budget: 0, candidates: [{ model: 'local' }] });
        expect(plan.attempts).toHaveLength(3);
        expect(plan.totalCost).toBe(0);
        expect(plan.unallocated).toBe(0);
    });

    it('skips an unaffordable candidate and keeps using an affordable one', () => {
        const plan = planBestOfN({
            attempts: 2,
            budget: 2,
            candidates: [
                { model: 'cheap', costPerAttempt: 1 },
                { model: 'pricey', costPerAttempt: 10 },
            ],
        });
        expect(plan.attempts.map((attempt) => attempt.model)).toEqual(['cheap', 'cheap']);
        expect(plan.totalCost).toBe(2);
    });

    it('allocates weighted attempts by share and is deterministic', () => {
        const request = {
            attempts: 6,
            strategy: 'weighted' as const,
            candidates: [
                { model: 'heavy', weight: 2 },
                { model: 'light', weight: 1 },
            ],
        };
        const plan = planBestOfN(request);
        expect(plan.attempts.filter((attempt) => attempt.model === 'heavy')).toHaveLength(4);
        expect(plan.attempts.filter((attempt) => attempt.model === 'light')).toHaveLength(2);
        expect(planBestOfN(request)).toEqual(plan);
    });

    it('drops weighted candidates that cannot fit the remaining budget', () => {
        const plan = planBestOfN({
            attempts: 4,
            budget: 2,
            strategy: 'weighted',
            candidates: [
                { model: 'cheap', costPerAttempt: 1, weight: 1 },
                { model: 'pricey', costPerAttempt: 10, weight: 3 },
            ],
        });
        expect(plan.attempts.map((attempt) => attempt.model)).toEqual(['cheap']);
        expect(plan.unallocated).toBe(3);
        expect(plan.totalCost).toBe(1);
    });

    it('handles zero attempts and no candidates', () => {
        expect(planBestOfN({ attempts: 0, candidates: [] })).toEqual({
            strategy: 'spread',
            attempts: [],
            unallocated: 0,
            totalCost: 0,
            budget: null,
        });
    });

    it('rejects invalid requests', () => {
        expect(() => planBestOfN({ attempts: -1, candidates: [] })).toThrow(RangeError);
        expect(() => planBestOfN({ attempts: 1.5, candidates: [] })).toThrow(RangeError);
        expect(() => planBestOfN({ attempts: 1, candidates: [] })).toThrow(RangeError);
        expect(() => planBestOfN({ attempts: 1, budget: -1, candidates: [{ model: 'a' }] })).toThrow(RangeError);
        expect(() => planBestOfN({ attempts: 1, strategy: 'random' as never, candidates: [{ model: 'a' }] })).toThrow(RangeError);
        expect(() =>
            planBestOfN({
                attempts: 1,
                candidates: [
                    { model: 'a' },
                    { model: 'a' },
                ],
            }),
        ).toThrow(/duplicate/);
        expect(() => planBestOfN({ attempts: 1, candidates: [{ model: 'a', costPerAttempt: -1 }] })).toThrow(RangeError);
        expect(() => planBestOfN({ attempts: 1, candidates: [{ model: 'a', weight: -1 }] })).toThrow(RangeError);
        expect(() =>
            planBestOfN({
                attempts: 2,
                strategy: 'weighted',
                candidates: [{ model: 'a', weight: 0 }],
            }),
        ).toThrow(/positive weight/);
        expect(() => planBestOfN(null as never)).toThrow(TypeError);
    });
});

describe('chooseWinner', () => {
    it('returns the highest score', () => {
        const winner = chooseWinner([
            { id: 'a', score: 10 },
            { id: 'b', score: 20 },
        ]);
        expect(winner?.id).toBe('b');
    });

    it('breaks score ties by cost, then duration, then id', () => {
        expect(
            chooseWinner([
                { id: 'a', score: 10, cost: 5 },
                { id: 'b', score: 10, cost: 1 },
            ])?.id,
        ).toBe('b');
        expect(
            chooseWinner([
                { id: 'a', score: 10, cost: 1, durationMs: 50 },
                { id: 'b', score: 10, cost: 1, durationMs: 10 },
            ])?.id,
        ).toBe('b');
        expect(
            chooseWinner([
                { id: 'b', score: 10, cost: 1, durationMs: 10 },
                { id: 'a', score: 10, cost: 1, durationMs: 10 },
            ])?.id,
        ).toBe('a');
    });

    it('ignores failed attempts and returns null when nothing remains', () => {
        expect(
            chooseWinner([
                { id: 'a', score: 100, failed: true },
                { id: 'b', score: 1 },
            ])?.id,
        ).toBe('b');
        expect(chooseWinner([{ id: 'a', score: 100, failed: true }])).toBeNull();
        expect(chooseWinner([])).toBeNull();
    });

    it('supports a custom score function', () => {
        const outcomes: AttemptOutcome[] = [
            { id: 'fast-expensive', score: 1, cost: 9 },
            { id: 'slow-cheap', score: 1, cost: 1 },
        ];
        expect(chooseWinner(outcomes, (outcome) => -(outcome.cost ?? 0))?.id).toBe('slow-cheap');
    });

    it('rejects duplicate ids and non-finite scores', () => {
        expect(() =>
            chooseWinner([
                { id: 'a', score: 1 },
                { id: 'a', score: 2 },
            ]),
        ).toThrow(/duplicate/);
        expect(() => chooseWinner([{ id: 'a', score: Number.NaN }])).toThrow(RangeError);
        expect(() => chooseWinner([{ id: ' ', score: 1 }])).toThrow(TypeError);
    });
});

describe('rankOutcomes', () => {
    it('orders all non-failed outcomes deterministically', () => {
        const ranked = rankOutcomes([
            { id: 'b', score: 10, cost: 2 },
            { id: 'a', score: 10, cost: 2 },
            { id: 'c', score: 20, cost: 9 },
            { id: 'failed', score: 99, failed: true },
        ]);
        expect(ranked.map((outcome) => outcome.id)).toEqual(['c', 'a', 'b']);
        expect(rankOutcomes([{ id: 'b', score: 1 }, { id: 'a', score: 1 }]).map((outcome) => outcome.id)).toEqual(['a', 'b']);
    });
});
