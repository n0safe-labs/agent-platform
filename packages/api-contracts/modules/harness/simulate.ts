import { z } from 'zod';
import { effectiveHarnessTools, resolveHarnessCapabilities, type HarnessBudgets, type HarnessPhase, type HarnessResolvedCapabilities, type HarnessSpec } from './spec';

export const harnessSimulationEventSchema = z.object({
    kind: z.string().trim().min(1).max(64),
    labels: z.array(z.string()).default([]),
    files: z.array(z.string()).default([]),
    risk: z.enum(['low', 'medium', 'high']).default('low'),
});
export type HarnessSimulationEvent = z.infer<typeof harnessSimulationEventSchema>;
export type HarnessSimulationEventInput = z.input<typeof harnessSimulationEventSchema>;

export interface HarnessSimulationOptions {
    /** Used when a phase has no minute budget, to turn steps into wall-clock time. */
    secondsPerStep?: number;
    /** Used when no explicit cost budget exists, to price the token budget. */
    costPerMillionTokens?: number;
}

export interface SimulatedHarnessPhase {
    phaseId: string;
    name: string;
    role: HarnessPhase['role'];
    tools: string[];
    budgets: HarnessBudgets;
    requires: string[];
    approval: HarnessPhase['approval'];
}

export interface HarnessApproval {
    phaseId: string;
    when: 'before' | 'after';
    reason: string;
}

export interface HarnessSimulationEstimate {
    steps: number;
    minutes: number;
    tokens: number;
    costUsd: number;
}

export interface HarnessSimulation {
    ok: boolean;
    event: HarnessSimulationEvent;
    plan: SimulatedHarnessPhase[];
    /** Union of the selected phases' effective allowlists. */
    toolAllowlist: string[];
    budgets: HarnessBudgets;
    approvals: HarnessApproval[];
    estimate: HarnessSimulationEstimate;
    /** MCP, skills, knowledge, sub-agents and model the run would get. */
    capabilities: HarnessResolvedCapabilities;
    diagnostics: string[];
}

function selectPhases(spec: HarnessSpec, event: HarnessSimulationEvent): HarnessPhase[] {
    const byId = new Map(spec.phases.map((phase) => [phase.id, phase]));
    const selected = new Set<string>();

    const include = (phase: HarnessPhase): void => {
        if (selected.has(phase.id)) return;
        selected.add(phase.id);
        for (const required of phase.requires) {
            const prerequisite = byId.get(required);
            if (prerequisite) include(prerequisite);
        }
    };

    for (const phase of spec.phases) {
        if (phase.triggers.length === 0 || phase.triggers.includes(event.kind)) include(phase);
    }
    return spec.phases.filter((phase) => selected.has(phase.id));
}

/** Plan a run for a synthetic event. No model, no worker, no I/O. */
export function simulateHarness(
    spec: HarnessSpec,
    eventInput: HarnessSimulationEventInput,
    options: HarnessSimulationOptions = {},
): HarnessSimulation {
    const event = harnessSimulationEventSchema.parse(eventInput);
    const selected = selectPhases(spec, event);
    const diagnostics: string[] = [];
    if (selected.length === 0) diagnostics.push(`no phase matches event "${event.kind}"`);

    const plan: SimulatedHarnessPhase[] = selected.map((phase) => ({
        phaseId: phase.id,
        name: phase.name,
        role: phase.role,
        tools: effectiveHarnessTools(spec, phase),
        budgets: phase.budgets,
        requires: phase.requires,
        approval: phase.approval,
    }));

    const sum = (field: keyof HarnessBudgets): number => plan.reduce((total, phase) => total + phase.budgets[field], 0);
    const budgets: HarnessBudgets = {
        maxSteps: spec.maxSteps > 0 ? spec.maxSteps : sum('maxSteps'),
        maxMinutes: sum('maxMinutes'),
        maxTokens: sum('maxTokens'),
        maxCostUsd: sum('maxCostUsd'),
    };

    const approvals: HarnessApproval[] = plan
        .filter((phase) => phase.approval !== 'none')
        .map((phase) => ({
            phaseId: phase.phaseId,
            when: phase.approval as 'before' | 'after',
            reason: `phase "${phase.phaseId}" requires approval ${phase.approval} it runs`,
        }));

    const secondsPerStep = options.secondsPerStep ?? 20;
    const costPerMillionTokens = options.costPerMillionTokens ?? 3;
    const estimate: HarnessSimulationEstimate = {
        steps: budgets.maxSteps,
        minutes: budgets.maxMinutes,
        tokens: budgets.maxTokens,
        costUsd:
            budgets.maxCostUsd > 0
                ? budgets.maxCostUsd
                : Math.round((budgets.maxTokens / 1_000_000) * costPerMillionTokens * 1_000_000) / 1_000_000,
    };
    estimate.minutes = Math.max(estimate.minutes, (estimate.steps * secondsPerStep) / 60);

    return {
        ok: plan.length > 0,
        event,
        plan,
        toolAllowlist: [...new Set(plan.flatMap((phase) => phase.tools))],
        budgets,
        approvals,
        estimate,
        capabilities: resolveHarnessCapabilities(spec),
        diagnostics,
    };
}
