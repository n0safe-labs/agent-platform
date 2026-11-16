import { describe, expect, it } from 'vitest';
import { evaluateCostBreaker, normalizeCostLimits, parseCostLimits } from './cost-breaker';

describe('evaluateCostBreaker', () => {
    it('continues below the soft limit, warns at it and stops at the hard limit', () => {
        const limits = { job: { softUsd: 1, hardUsd: 2 } };
        expect(evaluateCostBreaker(0.5, limits)).toMatchObject({ level: 'ok', action: 'continue' });
        expect(evaluateCostBreaker(1.2, limits)).toMatchObject({ level: 'soft', action: 'warn' });
        const hard = evaluateCostBreaker(2, limits);
        expect(hard).toMatchObject({ level: 'hard', action: 'stop', remainingUsd: 0 });
        expect(hard.message).toMatch(/stops/);
    });

    it('takes the tighter of the job and project ceilings', () => {
        const decision = evaluateCostBreaker(3, { job: { hardUsd: 10 }, project: { softUsd: 2.5, hardUsd: 20 } });
        expect(decision.level).toBe('soft');
        expect(decision.effectiveHardUsd).toBe(10);
        expect(decision.percent).toBeCloseTo(0.3);
    });

    it('stops on a project hard limit only when the project blocks new work', () => {
        const project = { hardUsd: 5, enforceHard: true };
        expect(evaluateCostBreaker(6, { project })).toMatchObject({ level: 'hard', action: 'stop' });
        expect(evaluateCostBreaker(6, { project: { hardUsd: 5, enforceHard: false } })).toMatchObject({ level: 'ok', action: 'continue' });
    });

    it('rejects nonsense and reads junk limits as no limit', () => {
        expect(() => evaluateCostBreaker(-1)).toThrow(RangeError);
        expect(() => evaluateCostBreaker(1, { job: { hardUsd: -2 } })).toThrow(RangeError);
        expect(parseCostLimits(null)).toBeNull();
        expect(parseCostLimits({ hardUsd: 'oops' })).toBeNull();
        expect(parseCostLimits({ softUsd: '1.5', hardUsd: 3 })).toEqual({ softUsd: 1.5, hardUsd: 3 });
    });

    it('swaps a hard ceiling placed below the soft one', () => {
        expect(normalizeCostLimits({ softUsd: 5, hardUsd: 2 })).toEqual({ softUsd: 2, hardUsd: 5 });
        expect(normalizeCostLimits(null)).toBeNull();
    });
});
