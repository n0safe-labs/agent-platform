/**
 * How much care a task deserves, decided before the agent starts.
 *
 * A one-line typo fix does not need a second opinion, and a migration of the payment tables should not be done on a first
 * guess. The platform reads the ticket (its size, what it asks for, its labels, how many repositories it touches) and picks a
 * tier; the tier decides which extra phases the agent's run gets:
 *
 *   quick     do it.
 *   standard  do it, then a read-only verifier checks the change against the ticket (one fix round if it finds a real problem).
 *   thorough  a read-only advisor reads the code and proposes a plan and the risks first, then standard.
 *
 * An operator can pin a tier per project or scope; "auto" is this assessment. Pure and unit tested.
 */
export const EFFORT_TIERS = ['quick', 'standard', 'thorough'] as const;
export type EffortTier = (typeof EFFORT_TIERS)[number];
export const EFFORT_SETTINGS = ['auto', ...EFFORT_TIERS] as const;
export type EffortSetting = (typeof EFFORT_SETTINGS)[number];

export const isEffortSetting = (value: unknown): value is EffortSetting => typeof value === 'string' && (EFFORT_SETTINGS as readonly string[]).includes(value);
export const effortSettingOf = (config: { effort?: string | null } | null | undefined): EffortSetting => (isEffortSetting(config?.effort) ? config.effort : 'auto');

export type Phase = 'advisor' | 'verifier';

export interface TaskSignals {
    title?: string | null;
    body?: string | null;
    /** What the person asked in their own words (the mention, a reply). */
    request?: string | null;
    labels?: readonly string[];
    role?: string | null;
    /** Repositories the run may write to, the main one included. */
    writeRepositories?: number;
    /** The ticket sits under an epic or a parent. */
    underEpic?: boolean;
    /** Other agents are working on something nearby right now. */
    relatedActive?: number;
    /** How many files the ticket or an earlier run suggests the change touches. */
    filesTouched?: number;
    /** 0..1: how much the ticket leaves open; estimated from its wording when absent. */
    uncertainty?: number;
}

/** What a tier costs: the model temperature, and the step budget it is worth. */
export const EFFORT_PROFILES: Record<EffortTier, { temperature: number; stepBudget: number }> = {
    quick: { temperature: 0.2, stepBudget: 20 },
    standard: { temperature: 0.3, stepBudget: 60 },
    thorough: { temperature: 0.2, stepBudget: 110 },
};

export interface TaskComplexity {
    /** The raw assessment score, before it became a tier. */
    score: number;
    files: number;
    uncertainty: number;
}

export interface EffortPlan {
    tier: EffortTier;
    phases: Phase[];
    reasons: string[];
    pinned: boolean;
    temperature: number;
    stepBudget: number;
    complexity: TaskComplexity;
}

const HARD: readonly RegExp[] = [
    /\bmigrat/, /\brefactor/, /\bre-?design/, /\brewrite\b/, /\barchitect/, /\bbreaking change/, /\bconcurren/, /\brace condition/, /\bdeadlock/,
    /\bsecurity\b/, /\bvulnerab/, /\bauth(?:entication|orization|n|z)?\b/, /\bpermission/, /\bpayment/, /\bbilling/, /\bencrypt/, /\bschema\b/,
    /\bdatabase\b/, /\bdata loss/, /\bperformance\b/, /\bscalab/, /\bbackward[s]? compat/, /\btransaction/,
];
const EASY: readonly RegExp[] = [/\btypo/, /\brename\b/, /\bcomment(?:s)?\b/, /\breadme\b/, /\bdocs?\b/, /\bdocumentation\b/, /\bbump\b/, /\bversion\b/, /\blint/, /\bformatting\b/, /\bwording\b/, /\btranslation/, /\bcopy\b/];
const UNCERTAIN: readonly RegExp[] = [/\btbd\b/, /\bunclear\b/, /\bunknown\b/, /\bnot sure\b/, /\binvestigat/, /\bexplore\b/, /\bfigure out\b/, /\bmaybe\b/, /\bpossibly\b/, /\bdecide\b/, /\boptions?\b/, /\?{2,}/];
const HEAVY_LABELS = new Set(['security', 'breaking', 'breaking-change', 'epic', 'architecture', 'migration', 'incident', 'p0', 'critical']);
const LIGHT_LABELS = new Set(['good first issue', 'good-first-issue', 'chore', 'docs', 'documentation', 'typo', 'trivial']);

const count = (patterns: readonly RegExp[], text: string) => patterns.filter((pattern) => pattern.test(text)).length;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function assessTask(signals: TaskSignals): { tier: EffortTier; score: number; reasons: string[]; complexity: TaskComplexity } {
    // Looking and reporting never changes anything: no phase adds anything to it.
    if (signals.role === 'code_reviewer' || signals.role === 'issue_triage') {
        return { tier: 'quick', score: 0, reasons: ['It only reads and reports'], complexity: { score: 0, files: 0, uncertainty: 0 } };
    }

    const reasons: string[] = [];
    const text = [signals.title, signals.body, signals.request].filter(Boolean).join('\n').toLowerCase();
    const words = text.split(/\s+/).filter(Boolean).length;
    let score = 1; // an ordinary ticket is a standard one
    const add = (points: number, reason: string) => {
        score += points;
        reasons.push(`${points > 0 ? '+' : ''}${points} ${reason}`);
    };

    if (words > 400) add(2, 'a long description');
    else if (words > 150) add(1, 'a detailed description');
    else if (words < 25) add(-1, 'a very short description');

    const items = text.split('\n').filter((line) => /^\s*(?:[-*•]|\d+[.)]|\[[ x]\])\s+\S/.test(line)).length;
    if (items >= 6) add(2, `${items} listed requirements`);
    else if (items >= 3) add(1, `${items} listed requirements`);

    const hard = Math.min(2, count(HARD, text));
    if (hard) add(hard * 2, 'it touches something risky (data, security, architecture, performance…)');
    const easy = Math.min(2, count(EASY, text));
    if (easy && !hard) add(-easy, 'it reads like a small change (docs, rename, wording…)');

    const labels = (signals.labels ?? []).map((label) => label.toLowerCase());
    if (labels.some((label) => HEAVY_LABELS.has(label))) add(2, 'a label that marks it as significant');
    if (labels.some((label) => LIGHT_LABELS.has(label))) add(-2, 'a label that marks it as small');

    const repositories = signals.writeRepositories ?? 1;
    if (repositories > 2) add(3, `${repositories} repositories to change`);
    else if (repositories > 1) add(2, 'more than one repository to change');
    if (signals.underEpic) add(1, 'it belongs to an epic');
    if ((signals.relatedActive ?? 0) > 0) add(1, 'other agents are working nearby');

    // How wide the change is: a ticket that names (or earlier runs show) many files is not a one-file edit.
    const files = Math.max(0, signals.filesTouched ?? 0);
    if (files > 20) add(3, `${files} files to touch`);
    else if (files > 5) add(2, `${files} files to touch`);
    else if (files > 1) add(1, `${files} files to touch`);

    // How much the ticket leaves open: explicit signal wins; otherwise the wording is the evidence.
    const uncertainty = signals.uncertainty === undefined ? clamp01(count(UNCERTAIN, text) / 3) : clamp01(signals.uncertainty);
    if (uncertainty >= 0.66) add(2, 'the description leaves real uncertainty');
    else if (uncertainty >= 0.33) add(1, 'the description leaves some uncertainty');

    const tier: EffortTier = score <= 0 ? 'quick' : score >= 5 ? 'thorough' : 'standard';
    return { tier, score, reasons, complexity: { score, files, uncertainty } };
}

/** The phases a tier adds around the agent's own run. */
export function phasesFor(tier: EffortTier, role?: string | null): Phase[] {
    if (role === 'code_reviewer' || role === 'issue_triage') return [];
    if (tier === 'thorough') return ['advisor', 'verifier'];
    if (tier === 'standard') return ['verifier'];
    return [];
}

/** A pinned tier wins; "auto" is the assessment. The reasons say why, for the session. */
export function resolveEffort(setting: EffortSetting, signals: TaskSignals): { tier: EffortTier; phases: Phase[]; reasons: string[]; pinned: boolean } {
    if (setting !== 'auto') return { tier: setting, phases: phasesFor(setting, signals.role), reasons: [`Set to ${setting} for this project`], pinned: true };
    const assessed = assessTask(signals);
    return { tier: assessed.tier, phases: phasesFor(assessed.tier, signals.role), reasons: assessed.reasons, pinned: false };
}

/**
 * The full decision: the tier and phases, plus the generation settings it earns (temperature) and a step budget, capped
 * by the platform's own maximum. `complexity` keeps the signals that moved the score so the decision can be recorded.
 */
export function planEffort(setting: EffortSetting, signals: TaskSignals, { maxSteps = 200 }: { maxSteps?: number } = {}): EffortPlan {
    const resolved = resolveEffort(setting, signals);
    const assessed = assessTask(signals);
    const profile = EFFORT_PROFILES[resolved.tier];
    const cap = Number.isFinite(maxSteps) && maxSteps > 0 ? Math.max(5, Math.floor(maxSteps)) : profile.stepBudget;
    return {
        ...resolved,
        temperature: profile.temperature,
        stepBudget: Math.max(5, Math.min(cap, profile.stepBudget)),
        complexity: assessed.complexity,
    };
}

/** One line for the session, the prompt and the effort.assessed event. */
export function renderEffortPlan(plan: EffortPlan): string {
    return `Care: ${plan.tier}${plan.phases.length ? ` (${plan.phases.join(' + ')})` : ''}; about ${plan.stepBudget} steps at temperature ${plan.temperature}${plan.pinned ? ', set for the project' : ''}.`;
}
