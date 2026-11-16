import { planEffort, renderEffortPlan, type EffortPlan, type EffortSetting, type TaskSignals } from '../utils/task-effort';

/**
 * The adaptive-effort decision as the job records it: the tier, the phases it earned, the generation settings and the
 * signals that moved the score. Building the event here keeps the reasoning with the numbers, so a job page can explain a
 * cheap run as easily as an expensive one.
 */
export interface EffortDecision extends EffortPlan {
    /** Stable event name for `events.record`. */
    type: 'effort.decided';
    message: string;
}

export function buildEffortDecision(setting: EffortSetting, signals: TaskSignals, { maxSteps = 200 }: { maxSteps?: number } = {}): EffortDecision {
    const plan = planEffort(setting, signals, { maxSteps });
    const reasons = plan.reasons.length ? plan.reasons : ['no signal stood out'];
    return {
        ...plan,
        reasons,
        type: 'effort.decided',
        message: renderEffortPlan(plan),
    };
}

/** The payload a job event stores (bounded reasons, no ticket text). */
export function effortDecisionPayload(decision: EffortDecision): Record<string, unknown> {
    return {
        tier: decision.tier,
        phases: decision.phases,
        pinned: decision.pinned,
        temperature: decision.temperature,
        stepBudget: decision.stepBudget,
        complexity: decision.complexity,
        reasons: decision.reasons.slice(0, 12).map((reason) => reason.slice(0, 200)),
    };
}
