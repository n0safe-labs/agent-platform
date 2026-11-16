import { compileHarness } from './compile';
import type { HarnessBudgets, HarnessPhaseRole, HarnessSpec } from './spec';

/** The pricing and shape assumptions an estimate is built on. Every one is reported back to the caller. */
export interface HarnessCostAssumptions {
    /** Characters per token; a rough English/code average. */
    charsPerToken: number;
    /** Tokens one tool definition costs in the prompt on every step. */
    toolDefinitionTokens: number;
    /** Steps assumed for a phase with no step budget. */
    defaultStepsPerPhase: number;
    /** Tokens the model writes per step. */
    outputTokensPerStep: number;
    /** USD per million input tokens. */
    inputUsdPerMillion: number;
    /** USD per million output tokens. */
    outputUsdPerMillion: number;
}

export const DEFAULT_HARNESS_COST_ASSUMPTIONS: HarnessCostAssumptions = {
    charsPerToken: 4,
    toolDefinitionTokens: 120,
    defaultStepsPerPhase: 6,
    outputTokensPerStep: 400,
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
};

export interface HarnessPhaseCostEstimate {
    phaseId: string;
    name: string;
    role: HarnessPhaseRole;
    /** Rendered prompt size, characters. */
    promptChars: number;
    promptTokens: number;
    /** System prompt + tool definitions, per step. */
    contextTokensPerStep: number;
    toolTokens: number;
    steps: number;
    stepsFromBudget: boolean;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    budgets: HarnessBudgets;
    /** Budget lines this phase would cross, already phrased for a person. */
    overBudget: string[];
}

export interface HarnessCostEstimate {
    phases: HarnessPhaseCostEstimate[];
    totals: { steps: number; inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number };
    assumptions: HarnessCostAssumptions;
    assumptionLines: string[];
    warnings: string[];
    /** True when the estimate crosses a phase budget or the harness step cap. */
    overBudget: boolean;
}

export interface HarnessCostEstimateOptions {
    /** Values used to render the prompts before measuring them. */
    variables?: Record<string, unknown>;
    assumptions?: Partial<HarnessCostAssumptions>;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

function assumptionLines(assumptions: HarnessCostAssumptions): string[] {
    return [
        `1 token ≈ ${assumptions.charsPerToken} characters`,
        `${assumptions.toolDefinitionTokens} tokens per tool definition, counted on every step`,
        `${assumptions.defaultStepsPerPhase} steps per phase when the phase sets no step budget`,
        `${assumptions.outputTokensPerStep} output tokens per step`,
        `pricing $${assumptions.inputUsdPerMillion}/million input and $${assumptions.outputUsdPerMillion}/million output tokens`,
    ];
}

/**
 * Estimate tokens and cost per phase from prompt lengths, tool allowlists and budgets.
 * Deterministic: same spec, same numbers. No model is called and no pricing API is read.
 */
export function estimateHarnessCost(spec: HarnessSpec, options: HarnessCostEstimateOptions = {}): HarnessCostEstimate {
    const assumptions: HarnessCostAssumptions = { ...DEFAULT_HARNESS_COST_ASSUMPTIONS, ...(options.assumptions ?? {}) };
    const compiled = compileHarness(spec, options.variables ?? {});
    const warnings: string[] = [];

    if (compiled.diagnostics.length > 0) {
        warnings.push(
            `${compiled.diagnostics.length} prompt placeholder(s) are unresolved; the estimate measures the placeholder text as written`,
        );
    }

    const phases: HarnessPhaseCostEstimate[] = compiled.phases.map((phase) => {
        const promptChars = phase.prompt.length;
        const promptTokens = Math.ceil(promptChars / assumptions.charsPerToken);
        const toolTokens = phase.toolAllowlist.length * assumptions.toolDefinitionTokens;
        const contextTokensPerStep = Math.ceil(phase.systemPrompt.length / assumptions.charsPerToken) + toolTokens;
        const stepsFromBudget = phase.budgets.maxSteps > 0;
        const steps = stepsFromBudget ? phase.budgets.maxSteps : assumptions.defaultStepsPerPhase;
        const inputTokens = contextTokensPerStep * steps;
        const outputTokens = assumptions.outputTokensPerStep * steps;
        const totalTokens = inputTokens + outputTokens;
        const costUsd = round4((inputTokens * assumptions.inputUsdPerMillion + outputTokens * assumptions.outputUsdPerMillion) / 1_000_000);

        const overBudget: string[] = [];
        if (phase.budgets.maxTokens > 0 && totalTokens > phase.budgets.maxTokens) {
            overBudget.push(`phase "${phase.id}" would use ${totalTokens} tokens, above its ${phase.budgets.maxTokens} token budget`);
        }
        if (phase.budgets.maxCostUsd > 0 && costUsd > phase.budgets.maxCostUsd) {
            overBudget.push(`phase "${phase.id}" would cost $${costUsd}, above its $${phase.budgets.maxCostUsd} budget`);
        }

        return {
            phaseId: phase.id,
            name: phase.name,
            role: phase.role,
            promptChars,
            promptTokens,
            contextTokensPerStep,
            toolTokens,
            steps,
            stepsFromBudget,
            inputTokens,
            outputTokens,
            totalTokens,
            costUsd,
            budgets: phase.budgets,
            overBudget,
        };
    });

    const totals = phases.reduce(
        (sum, phase) => ({
            steps: sum.steps + phase.steps,
            inputTokens: sum.inputTokens + phase.inputTokens,
            outputTokens: sum.outputTokens + phase.outputTokens,
            totalTokens: sum.totalTokens + phase.totalTokens,
            costUsd: round4(sum.costUsd + phase.costUsd),
        }),
        { steps: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 },
    );

    const phaseOverBudget = phases.flatMap((phase) => phase.overBudget);
    warnings.push(...phaseOverBudget);
    if (spec.maxSteps > 0 && totals.steps > spec.maxSteps) {
        warnings.push(`the estimate assumes ${totals.steps} steps, above the harness cap of ${spec.maxSteps}`);
    }

    return {
        phases,
        totals,
        assumptions,
        assumptionLines: assumptionLines(assumptions),
        warnings,
        overBudget: phaseOverBudget.length > 0 || (spec.maxSteps > 0 && totals.steps > spec.maxSteps),
    };
}
