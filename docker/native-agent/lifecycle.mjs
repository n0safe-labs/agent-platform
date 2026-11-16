// Loop lifecycle policy: stop conditions (structured reasons), per-phase budgets with one bounded extension, and the
// environment settings that turn the durable/deterministic behaviour on. Pure helpers; the loop owns the side effects.
import { readToolRetryConfig } from './retry-policy.mjs';
import { readToolPolicyConfig } from './tool-policy.mjs';
import { parseSteering } from './steering.mjs';

const int = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export function readStopConfig(env = process.env) {
    return {
        // 0 disables the corresponding stop condition.
        noProgressLimit: int(env.AGENT_NO_PROGRESS_LIMIT, 0, 50, 0),
        tokenBudget: int(env.AGENT_TOKEN_BUDGET, 0, 2_000_000_000, 0),
        timeBudgetMs: int(env.AGENT_TIME_BUDGET_SECONDS, 0, 86_400, 0) * 1000,
    };
}

/**
 * The structured end of a run. `successContract` is the caller's definition of done; a run that satisfies it ends even
 * if steps remain. The budget checks cover tokens and wall-clock time (steps are the loop's own maxSteps), and an
 * approval requirement ends the turn when a tool says it needs one. Every stop returns `{ reason, detail }`.
 */
export class StopController {
    constructor({ successContract = null, noProgressLimit = 0, tokenBudget = 0, timeBudgetMs = 0, approvalRequired = null, clock = Date.now } = {}) {
        this.successContract = typeof successContract === 'function' ? successContract : null;
        this.noProgressLimit = noProgressLimit;
        this.tokenBudget = tokenBudget;
        this.timeBudgetMs = timeBudgetMs;
        this.approvalRequired = typeof approvalRequired === 'function' ? approvalRequired : null;
        this.clock = clock;
        this.startedAt = clock();
        this.idleSteps = 0;
    }

    async successReason(state) {
        if (!this.successContract) return null;
        try {
            const verdict = await this.successContract(state);
            if (verdict === true) return { reason: 'success', detail: 'the success contract was satisfied' };
            if (verdict && verdict.satisfied === true) return { reason: 'success', detail: String(verdict.detail ?? 'the success contract was satisfied').slice(0, 300) };
            return null;
        } catch (error) {
            return { reason: 'success_check_failed', detail: String(error?.message ?? error).slice(0, 300) };
        }
    }

    budgetReason({ step, maxSteps, used = {}, elapsedMs = this.clock() - this.startedAt }) {
        if (maxSteps && step > maxSteps) return { reason: 'budget', detail: `the ${maxSteps}-step budget is exhausted` };
        if (this.tokenBudget && (used.total ?? 0) >= this.tokenBudget) return { reason: 'budget', detail: `the ${this.tokenBudget}-token budget is exhausted` };
        if (this.timeBudgetMs && elapsedMs >= this.timeBudgetMs) return { reason: 'budget', detail: `the ${Math.round(this.timeBudgetMs / 1000)}s time budget is exhausted` };
        return null;
    }

    noteProgress(productive) {
        this.idleSteps = productive ? 0 : this.idleSteps + 1;
        return this.idleSteps;
    }

    progressReason() {
        return this.noProgressLimit && this.idleSteps >= this.noProgressLimit
            ? { reason: 'no_progress', detail: `${this.idleSteps} steps in a row changed nothing` }
            : null;
    }

    /** A warning one step before the no-progress limit; null otherwise. The loop adds it as a platform note. */
    progressEscalation() {
        if (!this.noProgressLimit || this.idleSteps <= 0 || this.idleSteps >= this.noProgressLimit) return null;
        if (this.noProgressLimit - this.idleSteps > 1) return null;
        return { kind: 'no_progress_escalation', text: `${this.idleSteps} step${this.idleSteps === 1 ? '' : 's'} in a row changed nothing. One more idle step ends the run: change what you are doing now, verify something concrete, or state plainly what blocks you.` };
    }

    async approvalReason(state) {
        if (!this.approvalRequired) return null;
        try {
            const needed = await this.approvalRequired(state);
            return needed ? { reason: 'approval_required', detail: typeof needed === 'string' ? needed.slice(0, 300) : 'a tool needs approval before it may run' } : null;
        } catch {
            return null;
        }
    }
}

const PHASE_ORDER = ['plan', 'implement', 'verify'];

/**
 * Per-phase step/token/time limits. AGENT_PHASE_BUDGETS is JSON, for example
 * {"plan":{"steps":6},"implement":{"steps":30,"tokens":40000},"verify":{"steps":8,"minutes":4}}.
 * Steps are split over plan/implement/verify when unset; each exhausted phase may be extended once.
 */
export function readAdaptiveBudgets(env = process.env, maxSteps = 200) {
    const phases = [];
    let configured = null;
    try {
        configured = env.AGENT_PHASE_BUDGETS ? JSON.parse(env.AGENT_PHASE_BUDGETS) : null;
    } catch { /* a bad override falls back to the split */ }
    const defaults = { plan: Math.max(2, Math.round(maxSteps * 0.15)), implement: Math.max(3, Math.round(maxSteps * 0.7)) };
    const names = configured && typeof configured === 'object' ? Object.keys(configured) : PHASE_ORDER;
    for (const name of names) {
        const entry = configured?.[name] ?? {};
        const steps = int(entry.steps, 1, 500, name === 'verify' ? Math.max(1, maxSteps - defaults.plan - defaults.implement) : defaults[name] ?? 5);
        phases.push({
            name,
            steps,
            tokens: int(entry.tokens, 0, 2_000_000_000, 0),
            timeMs: int(entry.minutes, 0, 86_400, 0) * 60_000,
        });
    }
    return {
        phases,
        extensionSteps: int(env.AGENT_PHASE_EXTENSION_STEPS, 1, 100, 5),
        extensionTokens: int(env.AGENT_PHASE_EXTENSION_TOKENS, 0, 100_000_000, 0),
        extensionMs: int(env.AGENT_PHASE_EXTENSION_SECONDS, 0, 3600, 0) * 1000,
        extendOnce: String(env.AGENT_PHASE_EXTEND ?? '').trim() !== '0',
    };
}

export class PhaseBudget {
    constructor({ phases = [], extensionSteps = 5, extensionTokens = 0, extensionMs = 0, extendOnce = true } = {}) {
        this.phases = phases.map((phase) => ({ tokens: 0, timeMs: 0, ...phase }));
        this.extensionSteps = extensionSteps;
        this.extensionTokens = extensionTokens;
        this.extensionMs = extensionMs;
        this.extendOnce = extendOnce;
        this.current = null;
        this.baseline = null;
    }

    /** The phase whose step range contains `step`; the last phase covers anything beyond. */
    phaseAt(step) {
        let cursor = 1;
        for (const phase of this.phases) {
            if (step < cursor + phase.steps) return { ...phase, start: cursor };
            cursor += phase.steps;
        }
        return this.phases.length ? { ...this.phases.at(-1), start: cursor - this.phases.at(-1).steps } : null;
    }

    indexOf(name) {
        return this.phases.findIndex((phase) => phase.name === name);
    }

    /** Records the phase change and returns { phase, reason } where reason is null, 'steps', 'tokens' or 'time'. */
    track({ step, used = {}, elapsedMs = 0 }) {
        const phase = this.phaseAt(step);
        if (!phase) return { phase: null, reason: null };
        const index = this.indexOf(phase.name);
        if (this.current !== index) {
            this.current = index;
            this.baseline = { tokens: used.total ?? 0, time: elapsedMs, step };
        }
        if (step - this.baseline.step >= phase.steps) return { phase, reason: 'steps' };
        if (phase.tokens && (used.total ?? 0) - this.baseline.tokens >= phase.tokens) return { phase, reason: 'tokens' };
        if (phase.timeMs && elapsedMs - this.baseline.time >= phase.timeMs) return { phase, reason: 'time' };
        return { phase, reason: null };
    }

    /** One bounded extension of the named phase. Returns false when extensions are off or already used. */
    extend(name) {
        const index = this.indexOf(name);
        if (!this.extendOnce || index < 0 || this.phases[index].extended) return false;
        this.phases[index] = {
            ...this.phases[index],
            steps: this.phases[index].steps + this.extensionSteps,
            tokens: this.phases[index].tokens ? this.phases[index].tokens + this.extensionTokens : 0,
            timeMs: this.phases[index].timeMs ? this.phases[index].timeMs + this.extensionMs : 0,
            extended: true,
        };
        this.current = null; // re-baseline when the extended phase is re-entered
        return true;
    }
}

/** Every hardening switch, read once at startup. Unset means the historical behaviour. */
export function readHardeningConfig(env = process.env, maxSteps = 200) {
    const frozenAt = Date.parse(env.AGENT_FROZEN_TIME || '2024-01-01T00:00:00.000Z');
    const deterministic = String(env.AGENT_DETERMINISTIC ?? '').trim() === '1';
    return {
        deterministic,
        frozenAt: Number.isFinite(frozenAt) ? frozenAt : Date.parse('2024-01-01T00:00:00.000Z'),
        seed: int(env.AGENT_SEED, 0, 2_147_483_647, 42),
        checkpointDir: env.AGENT_CHECKPOINT_DIR || null,
        resume: String(env.AGENT_RESUME ?? '').trim() === '1',
        cassetteFile: env.AGENT_CASSETTE || null,
        cassetteMode: String(env.AGENT_CASSETTE_MODE ?? '').trim() === 'replay' ? 'replay' : 'record',
        steeringFile: env.AGENT_STEER_FILE || null,
        steeringItems: parseSteering(env.AGENT_STEER_QUEUE),
        cacheLayout: String(env.AGENT_PROMPT_CACHE ?? '').trim() === '1',
        parallelTools: String(env.AGENT_PARALLEL_TOOLS ?? '').trim() !== '0',
        toolRetry: readToolRetryConfig(env),
        recovery: String(env.AGENT_LOOP_RECOVERY ?? '').trim() === '0' ? null : { attempts: int(env.AGENT_RECOVERY_ATTEMPTS, 1, 5, 2) },
        stop: readStopConfig(env),
        budgets: readAdaptiveBudgets(env, maxSteps),
        toolPolicy: readToolPolicyConfig(env),
        questionBudget: int(env.AGENT_QUESTION_BUDGET, 0, 20, 3),
    };
}
