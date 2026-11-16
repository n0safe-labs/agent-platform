// Cost-aware model downgrade: when the run is under budget pressure, low-risk phases (plan, exploration) may use a
// cheaper configured model. Quality-critical phases (implementation, verification) never switch, and every switch is
// recorded with its reason so it can be shown and audited. Pure decision; the loop owns the model call.
export const QUALITY_CRITICAL_PHASES = new Set(['implement', 'verify', 'repair']);
export const DEFAULT_SAFE_PHASES = ['plan', 'explore'];
const DEFAULT_THRESHOLD = 0.8;

/**
 * AGENT_MODEL_DOWNGRADE is either a model id or JSON `{model, threshold, phases}`. Unset means the feature is off.
 * AGENT_MODEL_DOWNGRADE_THRESHOLD fills in the pressure threshold when the JSON does not.
 */
export function readCostPolicy(env = process.env) {
    const raw = String(env.AGENT_MODEL_DOWNGRADE ?? '').trim();
    if (!raw) return { enabled: false, cheapModel: '', threshold: DEFAULT_THRESHOLD, safePhases: DEFAULT_SAFE_PHASES };
    let configured = null;
    if (raw.startsWith('{')) {
        try {
            configured = JSON.parse(raw);
        } catch {
            configured = null;
        }
    }
    const cheapModel = typeof configured?.model === 'string' && configured.model.trim() ? configured.model.trim().slice(0, 200) : configured ? '' : raw.slice(0, 200);
    const thresholdValue = Number(configured?.threshold ?? env.AGENT_MODEL_DOWNGRADE_THRESHOLD);
    const threshold = Number.isFinite(thresholdValue) ? Math.min(1, Math.max(0.1, thresholdValue)) : DEFAULT_THRESHOLD;
    const phases = (Array.isArray(configured?.phases) ? configured.phases : DEFAULT_SAFE_PHASES)
        .filter((phase) => typeof phase === 'string' && phase.trim() && !QUALITY_CRITICAL_PHASES.has(phase))
        .slice(0, 6);
    return { enabled: Boolean(cheapModel), cheapModel, threshold, safePhases: phases.length ? phases : DEFAULT_SAFE_PHASES };
}

/** How close the run is to its tightest budget, in [0, 1]. Any signal can raise the pressure; none is required. */
export function budgetPressure({ used = {}, tokenBudget = 0, elapsedMs = 0, timeBudgetMs = 0, step = 0, maxSteps = 0 } = {}) {
    const fractions = [];
    if (tokenBudget) fractions.push((used.total ?? 0) / tokenBudget);
    if (timeBudgetMs) fractions.push(elapsedMs / timeBudgetMs);
    if (maxSteps) fractions.push(step / maxSteps);
    return Math.min(1, Math.max(0, ...fractions.map((value) => (Number.isFinite(value) ? value : 0))));
}

/**
 * Which model this phase should use: `{ model, downgraded, reason }`. A quality-critical phase is reported as such even
 * when a cheap model is configured, so the refusal is visible in the card.
 */
export function decideModel({ phase = null, baseModel = '', policy = null, pressure = 0 } = {}) {
    const fallback = { model: baseModel, downgraded: false, reason: '' };
    if (!policy?.enabled) return fallback;
    if (phase && QUALITY_CRITICAL_PHASES.has(phase)) return { ...fallback, reason: 'quality-critical' };
    if (!phase || !policy.safePhases.includes(phase)) return { ...fallback, reason: 'not-a-low-risk-phase' };
    if (pressure < policy.threshold) return { ...fallback, reason: 'budget-comfortable' };
    if (!baseModel || baseModel === policy.cheapModel) return fallback;
    return { model: policy.cheapModel, downgraded: true, reason: `budget pressure ${Math.round(pressure * 100)}%` };
}

/** Per-run chooser: keeps the current choice and the switches already reported, so the card is not spammed each step. */
export class CostAwareModelChooser {
    constructor(policy = null) {
        this.policy = policy;
        this.current = null;
        this.switches = [];
    }

    /** `{ model, downgraded, reason, changed }`; `changed` is true only the first time a phase switches model. */
    choose({ phase = null, baseModel = '', pressure = 0 } = {}) {
        const decision = decideModel({ phase, baseModel, policy: this.policy, pressure });
        const key = `${phase ?? ''}:${decision.model}`;
        const changed = decision.downgraded && this.current !== key;
        if (changed) {
            this.current = key;
            this.switches.push({ phase, from: baseModel, to: decision.model, reason: decision.reason, at: this.switches.length + 1 });
        }
        return { ...decision, changed };
    }
}
