// The adaptive-effort decision the controller passes to the worker (AGENT_EFFORT_PLAN, JSON). The worker applies only the
// safe parts: a step budget that fits inside its own cap, and a temperature only when the provider did not set one.
export const MAX_EFFORT_STEPS = 500;

/** AGENT_EFFORT_PLAN={tier,temperature,stepBudget,phases,reasons} -> a validated plan, or null when unset/unusable. */
export function readEffortPlan(env = process.env) {
    const raw = String(env.AGENT_EFFORT_PLAN ?? '').trim();
    if (!raw) return null;
    let value;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const temperature = Number(value.temperature);
    const stepBudget = Number.parseInt(value.stepBudget, 10);
    return {
        ...(typeof value.tier === 'string' ? { tier: value.tier.slice(0, 40) } : {}),
        ...(Number.isFinite(temperature) && temperature >= 0 && temperature <= 2 ? { temperature } : {}),
        ...(Number.isFinite(stepBudget) && stepBudget >= 5 ? { stepBudget: Math.min(MAX_EFFORT_STEPS, stepBudget) } : {}),
        ...(Array.isArray(value.phases) ? { phases: value.phases.filter((phase) => typeof phase === 'string').slice(0, 4) } : {}),
        ...(Array.isArray(value.reasons) ? { reasons: value.reasons.filter((reason) => typeof reason === 'string').slice(0, 8) } : {}),
    };
}

/** The run never gets more steps than it was configured with; a smaller effort budget is the only thing applied. */
export function effectiveMaxSteps(requested, plan) {
    const base = Number.isFinite(requested) ? Math.max(5, Math.floor(requested)) : 60;
    if (!plan?.stepBudget) return base;
    return Math.max(5, Math.min(base, plan.stepBudget));
}

/** A provider/operator temperature wins; the effort tier only fills the gap. */
export function effectiveGeneration(generation = {}, plan = null) {
    if (plan?.temperature === undefined || generation.temperature !== undefined) return generation;
    return { ...generation, temperature: plan.temperature };
}

/** One line for the worker log: the values this run actually got. */
export function effortPlanSummary(plan, { maxSteps, temperature } = {}) {
    if (!plan) return `effort unset (${maxSteps ?? '?'} steps${temperature !== undefined ? `, temperature ${temperature}` : ''})`;
    return `effort ${plan.tier ?? 'unset'} (${maxSteps ?? '?'} steps${temperature !== undefined ? `, temperature ${temperature}` : ''}${plan.phases?.length ? `, phases ${plan.phases.join('+')}` : ''})`;
}
