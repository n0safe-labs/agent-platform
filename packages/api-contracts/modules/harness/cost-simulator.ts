import { z } from 'zod';
import { estimateHarnessCost, type HarnessCostAssumptions, type HarnessPhaseCostEstimate } from './estimate';
import type { HarnessSpec } from './spec';

/** Compare configured models on estimated cost and time, with the usage history as the observed baseline. */

export const harnessModelPriceSchema = z.object({
    model: z.string().trim().min(1).max(200),
    provider: z.string().trim().max(64).default(''),
    inputUsdPerMillion: z.number().nonnegative().default(3),
    outputUsdPerMillion: z.number().nonnegative().default(15),
    /** Output tokens the model writes per second; used when no duration history exists. */
    tokensPerSecond: z.number().positive().default(60),
});
export type HarnessModelPrice = z.infer<typeof harnessModelPriceSchema>;
export type HarnessModelPriceInput = z.input<typeof harnessModelPriceSchema>;

export const harnessCostHistorySchema = z.object({
    jobs: z.number().int().nonnegative().default(0),
    medianDurationMs: z.number().nonnegative().nullable().default(null),
    medianCostUsd: z.number().nonnegative().nullable().default(null),
});
export type HarnessCostHistory = z.infer<typeof harnessCostHistorySchema>;

export interface HarnessModelPhaseSimulation {
    phaseId: string;
    name: string;
    costUsd: number;
    minutes: number;
    totalTokens: number;
}

export interface HarnessModelSimulation {
    model: string;
    provider: string;
    price: { inputUsdPerMillion: number; outputUsdPerMillion: number; tokensPerSecond: number };
    phases: HarnessModelPhaseSimulation[];
    totals: { steps: number; totalTokens: number; costUsd: number; minutes: number };
    /** `history` when the run duration came from stored medians, `throughput` otherwise. */
    timeSource: 'history' | 'throughput';
    /** Percentage change against the first requested model. */
    delta: { costPct: number; timePct: number };
    cheapest: boolean;
    fastest: boolean;
}

export interface HarnessCostSimulation {
    models: HarnessModelSimulation[];
    /** Per-phase detail for the first requested model, already priced with its own rates. */
    baselinePhases: HarnessPhaseCostEstimate[];
    history: HarnessCostHistory;
    /** How the history compares with the baseline model's price estimate. */
    historyDelta: { costPct: number; timePct: number } | null;
    assumptions: HarnessCostAssumptions;
    notes: string[];
}

export interface HarnessCostSimulationInput {
    spec: HarnessSpec;
    models: readonly HarnessModelPriceInput[];
    variables?: Record<string, unknown>;
    history?: Partial<HarnessCostHistory>;
    assumptions?: Partial<HarnessCostAssumptions>;
}

export const harnessModelPhaseSimulationSchema = z.object({
    phaseId: z.string(),
    name: z.string(),
    costUsd: z.number(),
    minutes: z.number(),
    totalTokens: z.number(),
});

export const harnessModelSimulationSchema = z.object({
    model: z.string(),
    provider: z.string(),
    price: z.object({ inputUsdPerMillion: z.number(), outputUsdPerMillion: z.number(), tokensPerSecond: z.number() }),
    phases: z.array(harnessModelPhaseSimulationSchema),
    totals: z.object({ steps: z.number(), totalTokens: z.number(), costUsd: z.number(), minutes: z.number() }),
    timeSource: z.enum(['history', 'throughput']),
    delta: z.object({ costPct: z.number(), timePct: z.number() }),
    cheapest: z.boolean(),
    fastest: z.boolean(),
});

export const harnessCostSimulationSchema = z.object({
    models: z.array(harnessModelSimulationSchema),
    baselinePhases: z.array(
        z.object({
            phaseId: z.string(),
            name: z.string(),
            role: z.string(),
            promptTokens: z.number(),
            steps: z.number(),
            totalTokens: z.number(),
            costUsd: z.number(),
            overBudget: z.array(z.string()),
        }),
    ),
    history: harnessCostHistorySchema,
    historyDelta: z.object({ costPct: z.number(), timePct: z.number() }).nullable(),
    assumptions: z.object({
        charsPerToken: z.number(),
        toolDefinitionTokens: z.number(),
        defaultStepsPerPhase: z.number(),
        outputTokensPerStep: z.number(),
        inputUsdPerMillion: z.number(),
        outputUsdPerMillion: z.number(),
    }),
    notes: z.array(z.string()),
});

const round = (value: number, places = 4): number => Math.round(value * 10 ** places) / 10 ** places;
const pctDelta = (value: number, base: number): number => (base === 0 ? 0 : round(((value - base) / base) * 100, 1));

function minutesFor(estimate: ReturnType<typeof estimateHarnessCost>, tokensPerSecond: number, history: HarnessCostHistory) {
    const measured = history.medianDurationMs === null ? null : history.medianDurationMs / 60_000;
    if (measured !== null) {
        const totalTokens = estimate.totals.totalTokens;
        return {
            source: 'history' as const,
            total: measured,
            phases: estimate.phases.map((phase) => round(totalTokens === 0 ? 0 : (phase.totalTokens / totalTokens) * measured, 3)),
        };
    }
    return {
        source: 'throughput' as const,
        total: round((estimate.totals.steps * estimate.assumptions.outputTokensPerStep) / tokensPerSecond / 60, 3),
        phases: estimate.phases.map((phase) => round((phase.steps * estimate.assumptions.outputTokensPerStep) / tokensPerSecond / 60, 3)),
    };
}

/** Price each model over the same spec each phase's tokens and time, then rank cost and speed. */
export function simulateHarnessCosts(input: HarnessCostSimulationInput): HarnessCostSimulation {
    const models = input.models.length > 0 ? input.models.map((model) => harnessModelPriceSchema.parse(model)) : [harnessModelPriceSchema.parse({ model: 'default' })];
    const history = harnessCostHistorySchema.parse(input.history ?? {});
    const notes: string[] = [];

    let baselinePhases: HarnessPhaseCostEstimate[] = [];
    let baselineAssumptions = estimateHarnessCost(input.spec, { ...(input.variables ? { variables: input.variables } : {}) }).assumptions;

    const simulations: HarnessModelSimulation[] = models.map((model, index) => {
        const estimate = estimateHarnessCost(input.spec, {
            ...(input.variables ? { variables: input.variables } : {}),
            assumptions: {
                ...(input.assumptions ?? {}),
                inputUsdPerMillion: model.inputUsdPerMillion,
                outputUsdPerMillion: model.outputUsdPerMillion,
            },
        });
        if (index === 0) {
            baselinePhases = estimate.phases;
            baselineAssumptions = estimate.assumptions;
        }
        const time = minutesFor(estimate, model.tokensPerSecond, history);
        return {
            model: model.model,
            provider: model.provider,
            price: {
                inputUsdPerMillion: model.inputUsdPerMillion,
                outputUsdPerMillion: model.outputUsdPerMillion,
                tokensPerSecond: model.tokensPerSecond,
            },
            phases: estimate.phases.map((phase, phaseIndex) => ({
                phaseId: phase.phaseId,
                name: phase.name,
                costUsd: phase.costUsd,
                minutes: time.phases[phaseIndex] ?? 0,
                totalTokens: phase.totalTokens,
            })),
            totals: {
                steps: estimate.totals.steps,
                totalTokens: estimate.totals.totalTokens,
                costUsd: estimate.totals.costUsd,
                minutes: time.total,
            },
            timeSource: time.source,
            delta: { costPct: 0, timePct: 0 },
            cheapest: false,
            fastest: false,
        };
    });

    const baseline = simulations[0]!;
    for (const simulation of simulations) {
        simulation.delta = { costPct: pctDelta(simulation.totals.costUsd, baseline.totals.costUsd), timePct: pctDelta(simulation.totals.minutes, baseline.totals.minutes) };
    }

    const cheapest = simulations.reduce((best, current) => (current.totals.costUsd < best.totals.costUsd ? current : best), baseline);
    const fastest = simulations.reduce((best, current) => (current.totals.minutes < best.totals.minutes ? current : best), baseline);
    cheapest.cheapest = true;
    fastest.fastest = true;

    if (history.medianCostUsd === null || history.medianDurationMs === null) {
        notes.push('No duration and cost history yet; time is estimated from the model throughput.');
    }
    if (history.jobs > 0 && history.medianCostUsd === null) notes.push('Runs are recorded but none carries a cost, so the cost history is empty.');

    const historyDelta =
        history.medianCostUsd === null || history.medianDurationMs === null
            ? null
            : {
                  costPct: pctDelta(history.medianCostUsd, baseline.totals.costUsd),
                  timePct: pctDelta(history.medianDurationMs / 60_000, baseline.totals.minutes),
              };

    return {
        models: simulations,
        baselinePhases,
        history,
        historyDelta,
        assumptions: baselineAssumptions,
        notes,
    };
}
