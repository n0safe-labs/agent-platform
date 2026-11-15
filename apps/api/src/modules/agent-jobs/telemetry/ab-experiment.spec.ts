import { describe, expect, it } from 'vitest';
import {
    assignExperimentVariant,
    evaluateExperiment,
    hashExperimentUnit,
    type ExperimentConfig,
    type ExperimentObservation,
} from './ab-experiment';

const config: ExperimentConfig = {
    id: 'exp',
    variants: [{ id: 'control' }, { id: 'treatment' }],
};

const unitsFor = (variant: string, count: number, source: ExperimentConfig = config): string[] => {
    const result: string[] = [];
    for (let index = 0; result.length < count && index < 5_000; index += 1) {
        const unit = `unit-${index}`;
        if (assignExperimentVariant(source, unit) === variant) result.push(unit);
    }
    if (result.length < count) throw new Error(`cannot find ${count} units for ${variant}`);
    return result;
};

const observations = (units: readonly string[], fields: Omit<ExperimentObservation, 'unit'>): ExperimentObservation[] =>
    units.map((unit) => ({ unit, ...fields }));

describe('assignExperimentVariant', () => {
    it('is deterministic for a unit and seed', () => {
        const first = assignExperimentVariant(config, 'user-42');
        const second = assignExperimentVariant(config, 'user-42');
        expect(second).toBe(first);
        expect(['control', 'treatment']).toContain(first);
    });

    it('moves at least one unit when the seed changes', () => {
        const moved = Array.from({ length: 50 }, (_, index) => `unit-${index}`).some(
            (unit) => assignExperimentVariant(config, unit) !== assignExperimentVariant({ ...config, seed: 'other' }, unit),
        );
        expect(moved).toBe(true);
    });

    it('respects weights approximately', () => {
        const weighted: ExperimentConfig = {
            seed: 'weighted',
            variants: [
                { id: 'control', weight: 70 },
                { id: 'treatment', weight: 30 },
            ],
        };
        const counts = { control: 0, treatment: 0 };
        for (let index = 0; index < 1_000; index += 1) {
            counts[assignExperimentVariant(weighted, `user-${index}`) as 'control' | 'treatment'] += 1;
        }
        expect(counts.control).toBeGreaterThan(620);
        expect(counts.control).toBeLessThan(780);
        expect(counts.treatment).toBeGreaterThan(220);
        expect(counts.treatment).toBeLessThan(380);
    });

    it('produces a fraction in [0, 1)', () => {
        for (let index = 0; index < 20; index += 1) {
            const value = hashExperimentUnit('seed', `unit-${index}`);
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThan(1);
        }
    });

    it('validates the config and unit', () => {
        expect(() => assignExperimentVariant({ variants: [] }, 'u')).toThrow(RangeError);
        expect(() =>
            assignExperimentVariant({ variants: [{ id: 'a' }, { id: 'a' }] }, 'u'),
        ).toThrow(/duplicate/);
        expect(() => assignExperimentVariant({ variants: [{ id: 'a', weight: 0 }] }, 'u')).toThrow(RangeError);
        expect(() => assignExperimentVariant(config, ' ')).toThrow(TypeError);
    });
});

describe('evaluateExperiment', () => {
    it('aggregates metrics and picks the higher score', () => {
        const controlUnits = unitsFor('control', 3);
        const treatmentUnits = unitsFor('treatment', 3);
        const result = evaluateExperiment(config, [
            ...observations(controlUnits, { score: 0.6, success: true, cost: 1, tokens: 10, durationMs: 100 }).map(
                (observation, index) => ({ ...observation, success: index < 2 }),
            ),
            ...observations(treatmentUnits, { score: 0.8, success: true, cost: 1.2, tokens: 12, durationMs: 110 }),
        ]);
        const control = result.variants.find((variant) => variant.variant === 'control')!;
        const treatment = result.variants.find((variant) => variant.variant === 'treatment')!;
        expect(control.metrics).toMatchObject({
            samples: 3,
            successes: 2,
            failures: 1,
            successRate: 2 / 3,
            meanScore: 0.6,
            meanCost: 1,
            meanTokens: 10,
            meanDurationMs: 100,
        });
        expect(treatment.metrics).toMatchObject({
            samples: 3,
            successRate: 1,
        });
        expect(treatment.metrics.meanScore).toBeCloseTo(0.8);
        expect(treatment.metrics.meanCost).toBeCloseTo(1.2);
        expect(treatment.metrics.totalCost).toBeCloseTo(3.6);
        expect(result.winner).toBe('treatment');
        expect(result.ranking).toEqual(['treatment', 'control']);
        expect(result.assignments).toEqual({ control: 3, treatment: 3 });
    });

    it('returns no winner when every variant misses the sample guardrail', () => {
        const controlUnits = unitsFor('control', 1);
        const result = evaluateExperiment(
            config,
            observations(controlUnits, { score: 1 }),
            { guardrails: { minSamplesPerVariant: 5 } },
        );
        expect(result.variants.every((variant) => !variant.eligible)).toBe(true);
        expect(result.variants.every((variant) => variant.violations.includes('insufficient-samples'))).toBe(true);
        expect(result.winner).toBeNull();
    });

    it('blocks a higher-scoring variant that exceeds the cost guardrail', () => {
        const controlUnits = unitsFor('control', 2);
        const treatmentUnits = unitsFor('treatment', 2);
        const result = evaluateExperiment(
            config,
            [
                ...observations(controlUnits, { score: 0.5, cost: 1 }),
                ...observations(treatmentUnits, { score: 0.9, cost: 2 }),
            ],
            { guardrails: { maxCostIncrease: 0.1 } },
        );
        const treatment = result.variants.find((variant) => variant.variant === 'treatment')!;
        expect(treatment.violations).toContain('cost-increase');
        expect(treatment.eligible).toBe(false);
        expect(result.winner).toBe('control');
    });

    it('enforces a success-rate floor', () => {
        const controlUnits = unitsFor('control', 2);
        const treatmentUnits = unitsFor('treatment', 2);
        const result = evaluateExperiment(
            config,
            [
                ...observations(controlUnits, { score: 0.9, success: false }),
                ...observations(treatmentUnits, { score: 0.7, success: true }),
            ],
            { primaryMetric: 'successRate', guardrails: { minSuccessRate: 0.9 } },
        );
        const control = result.variants.find((variant) => variant.variant === 'control')!;
        expect(control.violations).toContain('success-rate');
        expect(result.winner).toBe('treatment');
    });

    it('supports lower-is-better cost as the primary metric', () => {
        const controlUnits = unitsFor('control', 2);
        const treatmentUnits = unitsFor('treatment', 2);
        const result = evaluateExperiment(
            config,
            [
                ...observations(controlUnits, { score: 0.9, cost: 1 }),
                ...observations(treatmentUnits, { score: 0.5, cost: 0.5 }),
            ],
            { primaryMetric: 'cost' },
        );
        expect(result.ranking).toEqual(['treatment', 'control']);
        expect(result.winner).toBe('treatment');
    });

    it('requires a minimum score improvement when configured', () => {
        const controlUnits = unitsFor('control', 2);
        const treatmentUnits = unitsFor('treatment', 2);
        const result = evaluateExperiment(
            config,
            [
                ...observations(controlUnits, { score: 0.9 }),
                ...observations(treatmentUnits, { score: 0.85 }),
            ],
            { guardrails: { minScoreImprovement: 0.1 } },
        );
        const treatment = result.variants.find((variant) => variant.variant === 'treatment')!;
        expect(treatment.violations).toContain('score-improvement');
        expect(result.winner).toBe('control');
    });

    it('breaks ties in favour of the first configured variant', () => {
        const controlUnits = unitsFor('control', 2);
        const treatmentUnits = unitsFor('treatment', 2);
        const result = evaluateExperiment(config, [
            ...observations(controlUnits, { score: 0.5, success: true }),
            ...observations(treatmentUnits, { score: 0.5, success: true }),
        ]);
        expect(result.ranking).toEqual(['control', 'treatment']);
        expect(result.winner).toBe('control');
    });

    it('defaults the control to the first variant and validates options', () => {
        expect(evaluateExperiment(config, []).control).toBe('control');
        expect(() => evaluateExperiment(config, [], { control: 'missing' })).toThrow(RangeError);
        expect(() => evaluateExperiment(config, [], { primaryMetric: 'latency' as never })).toThrow(TypeError);
        expect(() =>
            evaluateExperiment(config, [], { guardrails: { minSamplesPerVariant: 0 } }),
        ).toThrow(RangeError);
        expect(() => evaluateExperiment(config, [], { guardrails: { minSuccessRate: 2 } })).toThrow(RangeError);
    });

    it('validates observations', () => {
        expect(() => evaluateExperiment(config, [{ unit: 'u', cost: -1 }])).toThrow(RangeError);
        expect(() => evaluateExperiment(config, [{ unit: ' ', score: 1 }])).toThrow(TypeError);
        expect(() => evaluateExperiment(config, [{ unit: 'u', success: 'yes' as never }])).toThrow(TypeError);
    });
});
