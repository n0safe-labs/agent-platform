/**
 * A/B experiment model: deterministic weighted assignment, metric aggregation and guarded winner selection.
 * Assignment hashes `seed:unit` with FNV-1a, so the same unit always lands in the same variant.
 */

export type ExperimentPrimaryMetric = 'score' | 'successRate' | 'cost' | 'durationMs';

export type ExperimentGuardrailViolation =
    | 'insufficient-samples'
    | 'success-rate'
    | 'cost-increase'
    | 'duration-increase'
    | 'score-improvement';

export interface ExperimentVariant {
    id: string;
    /** Relative assignment weight. Defaults to 1. */
    weight?: number;
}

export interface ExperimentConfig {
    id?: string;
    variants: readonly ExperimentVariant[];
    seed?: string;
}

export interface ExperimentGuardrails {
    minSamplesPerVariant?: number;
    /** Maximum relative cost increase over the control, e.g. 0.1 for +10%. */
    maxCostIncrease?: number;
    /** Maximum relative duration increase over the control. */
    maxDurationIncrease?: number;
    /** Absolute success-rate floor for every variant, between 0 and 1. */
    minSuccessRate?: number;
    /** Absolute score improvement a non-control variant must show over the control. */
    minScoreImprovement?: number;
}

export interface ExperimentObservation {
    unit: string;
    score?: number;
    success?: boolean;
    cost?: number;
    tokens?: number;
    durationMs?: number;
}

export interface VariantMetrics {
    samples: number;
    successes: number;
    failures: number;
    successRate: number | null;
    meanScore: number | null;
    meanCost: number | null;
    meanTokens: number | null;
    meanDurationMs: number | null;
    totalCost: number;
    totalTokens: number;
    totalDurationMs: number;
}

export interface VariantEvaluation {
    variant: string;
    metrics: VariantMetrics;
    eligible: boolean;
    violations: ExperimentGuardrailViolation[];
}

export interface ExperimentOptions {
    control?: string;
    primaryMetric?: ExperimentPrimaryMetric;
    guardrails?: ExperimentGuardrails;
}

export interface ExperimentResult {
    experimentId?: string;
    control: string;
    primaryMetric: ExperimentPrimaryMetric;
    assignments: Record<string, number>;
    variants: VariantEvaluation[];
    winner: string | null;
    ranking: string[];
}

interface PreparedVariant {
    id: string;
    weight: number;
}

interface PreparedConfig {
    id?: string;
    seed: string;
    variants: PreparedVariant[];
}

const nonEmpty = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
    return value.trim();
};

const finite = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be a finite number`);
    return value;
};

const nonNegative = (value: unknown, name: string): number => {
    const result = finite(value, name);
    if (result < 0) throw new RangeError(`${name} must be non-negative`);
    return result;
};

const prepareConfig = (config: ExperimentConfig): PreparedConfig => {
    if (!config || typeof config !== 'object') throw new TypeError('experiment config is required');
    if (!Array.isArray(config.variants) || config.variants.length === 0) {
        throw new RangeError('experiment needs at least one variant');
    }
    const ids = new Set<string>();
    const variants = config.variants.map((variant, index) => {
        if (!variant || typeof variant !== 'object') throw new TypeError(`variant at index ${index} must be an object`);
        const id = nonEmpty(variant.id, `variant at index ${index} id`);
        if (ids.has(id)) throw new RangeError(`duplicate variant id "${id}"`);
        ids.add(id);
        const weight = variant.weight === undefined ? 1 : finite(variant.weight, `variant "${id}" weight`);
        if (weight <= 0) throw new RangeError(`variant "${id}" weight must be positive`);
        return { id, weight };
    });
    const seed = config.seed === undefined ? (config.id === undefined ? 'default' : config.id) : nonEmpty(config.seed, 'seed');
    const id = config.id === undefined ? undefined : nonEmpty(config.id, 'experiment id');
    return { ...(id === undefined ? {} : { id }), seed, variants };
};

export const hashExperimentUnit = (seed: string, unit: string): number => {
    const input = `${seed}:${unit}`;
    let hash = 0x811c9dc5;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash / 0x100000000;
};

export const assignExperimentVariant = (config: ExperimentConfig, unit: string): string => {
    const prepared = prepareConfig(config);
    const name = nonEmpty(unit, 'unit');
    const totalWeight = prepared.variants.reduce((sum, variant) => sum + variant.weight, 0);
    let cursor = hashExperimentUnit(prepared.seed, name) * totalWeight;
    for (const variant of prepared.variants) {
        if (cursor < variant.weight) return variant.id;
        cursor -= variant.weight;
    }
    return prepared.variants[prepared.variants.length - 1].id;
};

const guardrailsOf = (input: ExperimentGuardrails | undefined): Required<ExperimentGuardrails> => {
    const minSamples = input?.minSamplesPerVariant ?? 1;
    if (!Number.isInteger(minSamples) || minSamples <= 0) {
        throw new RangeError('minSamplesPerVariant must be a positive integer');
    }
    const maxCostIncrease = input?.maxCostIncrease === undefined ? Infinity : nonNegative(input.maxCostIncrease, 'maxCostIncrease');
    const maxDurationIncrease =
        input?.maxDurationIncrease === undefined ? Infinity : nonNegative(input.maxDurationIncrease, 'maxDurationIncrease');
    const minSuccessRate = input?.minSuccessRate === undefined ? 0 : finite(input.minSuccessRate, 'minSuccessRate');
    if (minSuccessRate < 0 || minSuccessRate > 1) throw new RangeError('minSuccessRate must be between 0 and 1');
    const minScoreImprovement =
        input?.minScoreImprovement === undefined ? 0 : finite(input.minScoreImprovement, 'minScoreImprovement');
    return { minSamplesPerVariant: minSamples, maxCostIncrease, maxDurationIncrease, minSuccessRate, minScoreImprovement };
};

interface Accumulator {
    samples: number;
    successes: number;
    failures: number;
    scoreSum: number;
    scoreCount: number;
    costSum: number;
    costCount: number;
    tokensSum: number;
    tokensCount: number;
    durationSum: number;
    durationCount: number;
}

const emptyAccumulator = (): Accumulator => ({
    samples: 0,
    successes: 0,
    failures: 0,
    scoreSum: 0,
    scoreCount: 0,
    costSum: 0,
    costCount: 0,
    tokensSum: 0,
    tokensCount: 0,
    durationSum: 0,
    durationCount: 0,
});

const metricsFor = (accumulator: Accumulator): VariantMetrics => ({
    samples: accumulator.samples,
    successes: accumulator.successes,
    failures: accumulator.failures,
    successRate:
        accumulator.successes + accumulator.failures === 0
            ? null
            : accumulator.successes / (accumulator.successes + accumulator.failures),
    meanScore: accumulator.scoreCount === 0 ? null : accumulator.scoreSum / accumulator.scoreCount,
    meanCost: accumulator.costCount === 0 ? null : accumulator.costSum / accumulator.costCount,
    meanTokens: accumulator.tokensCount === 0 ? null : accumulator.tokensSum / accumulator.tokensCount,
    meanDurationMs: accumulator.durationCount === 0 ? null : accumulator.durationSum / accumulator.durationCount,
    totalCost: accumulator.costSum,
    totalTokens: accumulator.tokensSum,
    totalDurationMs: accumulator.durationSum,
});

const metricValue = (metrics: VariantMetrics, primary: ExperimentPrimaryMetric): number | null => {
    switch (primary) {
        case 'score':
            return metrics.meanScore;
        case 'successRate':
            return metrics.successRate;
        case 'cost':
            return metrics.meanCost;
        case 'durationMs':
            return metrics.meanDurationMs;
        default:
            throw new TypeError(`unknown primary metric "${String(primary)}"`);
    }
};

export const evaluateExperiment = (
    config: ExperimentConfig,
    observations: readonly ExperimentObservation[],
    options: ExperimentOptions = {},
): ExperimentResult => {
    if (!Array.isArray(observations)) throw new TypeError('experiment observations must be an array');
    const prepared = prepareConfig(config);
    const primaryMetric = options.primaryMetric ?? 'score';
    if (!['score', 'successRate', 'cost', 'durationMs'].includes(primaryMetric)) {
        throw new TypeError(`unknown primary metric "${String(primaryMetric)}"`);
    }
    const control = nonEmpty(options.control ?? prepared.variants[0].id, 'control');
    if (!prepared.variants.some((variant) => variant.id === control)) {
        throw new RangeError(`control variant "${control}" does not exist`);
    }
    const guardrails = guardrailsOf(options.guardrails);

    const accumulators = new Map(prepared.variants.map((variant) => [variant.id, emptyAccumulator()]));
    const assignments: Record<string, number> = Object.fromEntries(prepared.variants.map((variant) => [variant.id, 0]));

    for (const [index, observation] of observations.entries()) {
        if (!observation || typeof observation !== 'object') {
            throw new TypeError(`observation at index ${index} must be an object`);
        }
        const unit = nonEmpty(observation.unit, `observation at index ${index} unit`);
        const variant = assignExperimentVariant(config, unit);
        const accumulator = accumulators.get(variant);
        if (!accumulator) throw new RangeError(`assigned unknown variant "${variant}"`);
        accumulator.samples += 1;
        assignments[variant] += 1;

        if (observation.success !== undefined) {
            if (typeof observation.success !== 'boolean') {
                throw new TypeError(`observation at index ${index} success must be a boolean`);
            }
            if (observation.success) accumulator.successes += 1;
            else accumulator.failures += 1;
        }
        if (observation.score !== undefined) {
            accumulator.scoreSum += finite(observation.score, `observation at index ${index} score`);
            accumulator.scoreCount += 1;
        }
        if (observation.cost !== undefined) {
            accumulator.costSum += nonNegative(observation.cost, `observation at index ${index} cost`);
            accumulator.costCount += 1;
        }
        if (observation.tokens !== undefined) {
            accumulator.tokensSum += nonNegative(observation.tokens, `observation at index ${index} tokens`);
            accumulator.tokensCount += 1;
        }
        if (observation.durationMs !== undefined) {
            accumulator.durationSum += nonNegative(observation.durationMs, `observation at index ${index} durationMs`);
            accumulator.durationCount += 1;
        }
    }

    const metricsById = new Map(
        prepared.variants.map((variant) => [variant.id, metricsFor(accumulators.get(variant.id) ?? emptyAccumulator())]),
    );
    const controlMetrics = metricsById.get(control) ?? metricsFor(emptyAccumulator());

    const evaluations: VariantEvaluation[] = prepared.variants.map((variant) => {
        const metrics = metricsById.get(variant.id) ?? metricsFor(emptyAccumulator());
        const violations: ExperimentGuardrailViolation[] = [];
        if (metrics.samples < guardrails.minSamplesPerVariant) violations.push('insufficient-samples');
        if (guardrails.minSuccessRate > 0 && (metrics.successRate === null || metrics.successRate < guardrails.minSuccessRate)) {
            violations.push('success-rate');
        }
        if (variant.id !== control) {
            if (metrics.meanCost !== null && controlMetrics.meanCost !== null) {
                const ceiling = controlMetrics.meanCost * (1 + guardrails.maxCostIncrease);
                if (metrics.meanCost > ceiling) violations.push('cost-increase');
            }
            if (metrics.meanDurationMs !== null && controlMetrics.meanDurationMs !== null) {
                const ceiling = controlMetrics.meanDurationMs * (1 + guardrails.maxDurationIncrease);
                if (metrics.meanDurationMs > ceiling) violations.push('duration-increase');
            }
            if (primaryMetric === 'score' && controlMetrics.meanScore !== null) {
                if (
                    metrics.meanScore === null ||
                    metrics.meanScore - controlMetrics.meanScore < guardrails.minScoreImprovement
                ) {
                    violations.push('score-improvement');
                }
            }
        }
        return { variant: variant.id, metrics, eligible: violations.length === 0, violations };
    });

    const order = new Map(prepared.variants.map((variant, index) => [variant.id, index]));
    const higherIsBetter = primaryMetric === 'score' || primaryMetric === 'successRate';
    const ranked = [...evaluations].sort((left, right) => {
        const leftValue = metricValue(left.metrics, primaryMetric);
        const rightValue = metricValue(right.metrics, primaryMetric);
        if (leftValue !== rightValue) {
            if (leftValue === null) return 1;
            if (rightValue === null) return -1;
            return higherIsBetter ? rightValue - leftValue : leftValue - rightValue;
        }
        return (order.get(left.variant) ?? 0) - (order.get(right.variant) ?? 0);
    });

    return {
        ...(prepared.id === undefined ? {} : { experimentId: prepared.id }),
        control,
        primaryMetric,
        assignments,
        variants: evaluations,
        winner: ranked.find((evaluation) => evaluation.eligible)?.variant ?? null,
        ranking: ranked.map((evaluation) => evaluation.variant),
    };
};
