import type { EffortPlan } from '../utils/task-effort';

/**
 * The opt-in runtime passes a job may enable, normalized once for the worker environment. Everything defaults to off; a
 * boolean setting can at most turn a pass on in its safe mode (self-critique `auto`, dry-run `preview`), never in
 * `confirm` mode. The effort decision is passed as JSON so the worker can apply the step budget and temperature.
 */
export type SelfCritiqueMode = 'off' | 'auto' | 'always';
export type DryRunMode = 'off' | 'preview' | 'confirm';

export function normalizeSelfCritique(value: unknown): SelfCritiqueMode {
    if (value === true) return 'auto';
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return text === 'auto' || text === 'always' ? text : 'off';
}

export function normalizeDryRun(value: unknown): DryRunMode {
    if (value === true) return 'preview';
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return text === 'preview' || text === 'confirm' ? text : 'off';
}

export interface RuntimeFeatureInput {
    selfCritique?: unknown;
    dryRun?: unknown;
    effort?: EffortPlan | null;
}

/** The env vars the native worker reads. Only `native-agent` runs use them. */
export function runtimeFeatureEnv({ selfCritique, dryRun, effort }: RuntimeFeatureInput): Record<string, string> {
    const out: Record<string, string> = {
        AGENT_SELF_CRITIQUE: normalizeSelfCritique(selfCritique),
        AGENT_DRY_RUN: normalizeDryRun(dryRun),
    };
    if (effort) {
        out.AGENT_EFFORT_PLAN = JSON.stringify({
            tier: effort.tier,
            phases: effort.phases,
            temperature: effort.temperature,
            stepBudget: effort.stepBudget,
            reasons: effort.reasons.slice(0, 8).map((reason) => reason.slice(0, 200)),
        });
    }
    return out;
}
