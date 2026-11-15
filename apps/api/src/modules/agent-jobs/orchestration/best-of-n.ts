/**
 * Best-of-N attempt allocation and winner selection.
 *
 * Allocation is deterministic and budget-aware: the planner never books an attempt whose estimated cost would exceed the
 * total budget. Winner selection is deterministic too: score first, then cheaper, then faster, then id.
 */

export type AllocationStrategy = 'spread' | 'cheapest' | 'weighted';

export interface ModelCandidate {
    model: string;
    /** Estimated cost of one attempt. Defaults to 0. */
    costPerAttempt?: number;
    /** Relative share of attempts for the weighted strategy. Defaults to 1. */
    weight?: number;
}

export interface BestOfNRequest {
    attempts: number;
    /** Total cost ceiling. Unlimited when omitted. */
    budget?: number;
    candidates: readonly ModelCandidate[];
    strategy?: AllocationStrategy;
}

export interface AllocatedAttempt {
    attempt: number;
    model: string;
    cost: number;
}

export interface BestOfNPlan {
    strategy: AllocationStrategy;
    attempts: AllocatedAttempt[];
    /** Attempts that did not fit in the budget. */
    unallocated: number;
    totalCost: number;
    /** null means unlimited. */
    budget: number | null;
}

export interface AttemptOutcome {
    id: string;
    /** Higher is better. */
    score: number;
    cost?: number;
    durationMs?: number;
    failed?: boolean;
}

export type ScoreFunction<T extends AttemptOutcome> = (outcome: T) => number;

const STRATEGIES: readonly AllocationStrategy[] = ['spread', 'cheapest', 'weighted'];
const EPSILON = 1e-9;

const normalizeCandidates = (candidates: readonly ModelCandidate[]): Required<ModelCandidate>[] => {
    if (!Array.isArray(candidates)) throw new TypeError('candidates must be an array');
    const models = new Set<string>();
    return candidates.map((candidate) => {
        if (typeof candidate !== 'object' || candidate === null || typeof candidate.model !== 'string' || candidate.model.trim() === '') {
            throw new TypeError('each candidate needs a non-empty model name');
        }
        if (models.has(candidate.model)) throw new RangeError(`duplicate model candidate "${candidate.model}"`);
        models.add(candidate.model);
        const cost = candidate.costPerAttempt ?? 0;
        if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
            throw new RangeError(`candidate "${candidate.model}" costPerAttempt must be finite and non-negative`);
        }
        const weight = candidate.weight ?? 1;
        if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
            throw new RangeError(`candidate "${candidate.model}" weight must be finite and non-negative`);
        }
        return { model: candidate.model, costPerAttempt: cost, weight };
    });
};

const allocateQuotas = (attempts: number, weights: readonly number[]): number[] => {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (attempts > 0 && total <= 0) throw new RangeError('weighted allocation needs at least one positive weight');
    if (total <= 0) return weights.map(() => 0);

    const quotas = weights.map((weight) => Math.floor((attempts * weight) / total));
    let assigned = quotas.reduce((sum, quota) => sum + quota, 0);
    const order = weights
        .map((_, index) => index)
        .sort((a, b) => {
            const fractionA = (attempts * weights[a]) / total - quotas[a];
            const fractionB = (attempts * weights[b]) / total - quotas[b];
            return fractionB - fractionA || a - b;
        });
    for (let index = 0; assigned < attempts; index += 1, assigned += 1) quotas[order[index % order.length]] += 1;
    return quotas;
};

const firstAffordable = (
    order: readonly number[],
    candidates: readonly Required<ModelCandidate>[],
    remaining: number,
): number | null => {
    for (const index of order) {
        if (candidates[index].costPerAttempt <= remaining + EPSILON) return index;
    }
    return null;
};

export function planBestOfN(request: BestOfNRequest): BestOfNPlan {
    if (typeof request !== 'object' || request === null) throw new TypeError('best-of-n request must be an object');
    if (!Number.isInteger(request.attempts) || request.attempts < 0) {
        throw new RangeError('attempts must be a non-negative integer');
    }
    const budget = request.budget ?? null;
    if (budget !== null && (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0)) {
        throw new RangeError('budget must be a finite, non-negative number');
    }
    const strategy = request.strategy ?? 'spread';
    if (!STRATEGIES.includes(strategy)) throw new RangeError(`unknown allocation strategy "${strategy}"`);

    const candidates = normalizeCandidates(request.candidates);
    if (request.attempts > 0 && candidates.length === 0) throw new RangeError('at least one model candidate is required');

    const limit = budget ?? Number.POSITIVE_INFINITY;
    let spent = 0;
    const picks: number[] = [];
    const byCheapest = candidates
        .map((_, index) => index)
        .sort((a, b) => candidates[a].costPerAttempt - candidates[b].costPerAttempt || (candidates[a].model < candidates[b].model ? -1 : 1));

    if (strategy === 'cheapest') {
        while (picks.length < request.attempts) {
            const chosen = firstAffordable(byCheapest, candidates, limit - spent);
            if (chosen === null) break;
            picks.push(chosen);
            spent += candidates[chosen].costPerAttempt;
        }
    } else if (strategy === 'spread') {
        let cursor = 0;
        while (picks.length < request.attempts) {
            const order = candidates.map((_, step) => (cursor + step) % candidates.length);
            const chosen = firstAffordable(order, candidates, limit - spent);
            if (chosen === null) break;
            picks.push(chosen);
            spent += candidates[chosen].costPerAttempt;
            cursor = (chosen + 1) % candidates.length;
        }
    } else {
        const quotas = allocateQuotas(request.attempts, candidates.map((candidate) => candidate.weight));
        while (picks.length < request.attempts) {
            let chosen = -1;
            for (let index = 0; index < candidates.length; index += 1) {
                if (quotas[index] > 0 && (chosen < 0 || quotas[index] > quotas[chosen])) chosen = index;
            }
            if (chosen < 0) break;
            if (candidates[chosen].costPerAttempt > limit - spent + EPSILON) {
                quotas[chosen] = 0;
                continue;
            }
            picks.push(chosen);
            quotas[chosen] -= 1;
            spent += candidates[chosen].costPerAttempt;
        }
    }

    return {
        strategy,
        attempts: picks.map((index, attempt) => ({ attempt, model: candidates[index].model, cost: candidates[index].costPerAttempt })),
        unallocated: request.attempts - picks.length,
        totalCost: spent,
        budget,
    };
}

const outcomeScore = <T extends AttemptOutcome>(outcome: T, score: ScoreFunction<T>): number => {
    if (typeof outcome !== 'object' || outcome === null || typeof outcome.id !== 'string' || outcome.id.trim() === '') {
        throw new TypeError('outcome needs a non-empty id');
    }
    const value = score(outcome);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`outcome "${outcome.id}" has a non-finite score`);
    return value;
};

const compareCost = (a: AttemptOutcome, b: AttemptOutcome): number => (a.cost ?? Number.POSITIVE_INFINITY) - (b.cost ?? Number.POSITIVE_INFINITY);
const compareDuration = (a: AttemptOutcome, b: AttemptOutcome): number =>
    (a.durationMs ?? Number.POSITIVE_INFINITY) - (b.durationMs ?? Number.POSITIVE_INFINITY);
const compareId = (a: AttemptOutcome, b: AttemptOutcome): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Best first. Failed attempts are ignored. Throws on duplicate ids, which would make the winner ambiguous. */
export function rankOutcomes<T extends AttemptOutcome>(
    outcomes: readonly T[],
    score: ScoreFunction<T> = (outcome) => outcome.score,
): T[] {
    if (!Array.isArray(outcomes)) throw new TypeError('outcomes must be an array');
    const ids = new Set<string>();
    for (const outcome of outcomes) {
        if (typeof outcome !== 'object' || outcome === null || typeof outcome.id !== 'string' || outcome.id.trim() === '') {
            throw new TypeError('outcome needs a non-empty id');
        }
        if (ids.has(outcome.id)) throw new RangeError(`duplicate outcome id "${outcome.id}"`);
        ids.add(outcome.id);
    }
    return outcomes
        .filter((outcome) => !outcome.failed)
        .map((outcome) => ({ outcome, value: outcomeScore(outcome, score) }))
        .sort(
            (a, b) =>
                b.value - a.value ||
                compareCost(a.outcome, b.outcome) ||
                compareDuration(a.outcome, b.outcome) ||
                compareId(a.outcome, b.outcome),
        )
        .map((entry) => entry.outcome);
}

export function chooseWinner<T extends AttemptOutcome>(
    outcomes: readonly T[],
    score: ScoreFunction<T> = (outcome) => outcome.score,
): T | null {
    return rankOutcomes(outcomes, score)[0] ?? null;
}
