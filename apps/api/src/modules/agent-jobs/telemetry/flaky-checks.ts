/**
 * Flaky check detection across runs. Pure: the caller feeds check outcomes (one per named check per test run); this
 * module compares the pass/fail sequence for each name and counts how often it alternated.
 *
 * A check is flaky when it both passed and failed and the sequence flipped at least once. Failing every time is a
 * repeated failure (a broken test or product), not a flake; one failure alone proves nothing.
 */

export type CheckStatus = 'pass' | 'fail' | 'skipped';

export interface CheckOutcome {
    /** Test/check name, as the runner or `agent-test-report` printed it. */
    name: string;
    status: CheckStatus;
    /** One test-run identity (a row id); names are compared across different runs. */
    runId: string;
    jobId: string;
    repository: string;
    at: string;
    environment?: string | null;
}

export type FlakyVerdict = 'flaky' | 'repeated-failure' | 'single-failure' | 'stable' | 'skipped-only';

export interface FlakyCheck {
    name: string;
    runs: number;
    passes: number;
    fails: number;
    skips: number;
    /** Pass/fail transitions in chronological order (skips ignored). */
    flips: number;
    verdict: FlakyVerdict;
    confidence: 'high' | 'medium' | 'low';
    repositories: string[];
    recent: Array<{ runId: string; jobId: string; repository: string; at: string; status: CheckStatus }>;
}

export interface FlakyCheckReport {
    available: boolean;
    reason: string | null;
    checks: FlakyCheck[];
    flakyCount: number;
    runs: number;
    window: { from: string | null; to: string | null };
}

export interface FlakyCheckOptions {
    /** At least this many distinct runs must name the same check before it is compared. Default 2. */
    minRuns?: number;
    recent?: number;
}

const ORDER: Record<FlakyVerdict, number> = { flaky: 0, 'repeated-failure': 1, 'single-failure': 2, stable: 3, 'skipped-only': 4 };

const time = (value: string): number => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
};

const isStatus = (value: unknown): value is CheckStatus => value === 'pass' || value === 'fail' || value === 'skipped';

const confidenceOf = (verdict: FlakyVerdict, runs: number, flips: number, fails: number): FlakyCheck['confidence'] => {
    if (verdict === 'flaky') return flips >= 2 && runs >= 4 ? 'high' : 'medium';
    if (verdict === 'repeated-failure') return fails >= 3 ? 'high' : 'medium';
    return 'low';
};

export const detectFlakyChecks = (outcomes: readonly CheckOutcome[], options: FlakyCheckOptions = {}): FlakyCheckReport => {
    const minRuns = Math.max(2, options.minRuns ?? 2);
    const recentLimit = Math.max(1, options.recent ?? 8);
    const times = outcomes.map((outcome) => time(outcome.at)).filter((value) => value > 0);
    const window = times.length
        ? { from: new Date(Math.min(...times)).toISOString(), to: new Date(Math.max(...times)).toISOString() }
        : { from: null, to: null };

    const runIds = new Set<string>();
    for (const outcome of outcomes) if (outcome.runId) runIds.add(outcome.runId);

    if (!outcomes.length) return { available: false, reason: 'No named check was recorded in this window.', checks: [], flakyCount: 0, runs: 0, window };
    if (runIds.size < minRuns) {
        return {
            available: false,
            reason: `Flaky detection compares at least ${minRuns} runs; this window has ${runIds.size}.`,
            checks: [],
            flakyCount: 0,
            runs: runIds.size,
            window,
        };
    }

    const groups = new Map<string, Map<string, CheckOutcome>>();
    for (const outcome of outcomes) {
        if (typeof outcome.name !== 'string' || !outcome.name.trim()) continue;
        if (!isStatus(outcome.status)) continue;
        const name = outcome.name.trim();
        const runs = groups.get(name) ?? new Map<string, CheckOutcome>();
        const key = outcome.runId || outcome.jobId;
        const previous = runs.get(key);
        // One outcome per run and name; a later row supersedes an earlier one.
        if (!previous || time(outcome.at) >= time(previous.at)) runs.set(key, outcome);
        groups.set(name, runs);
    }

    const checks: FlakyCheck[] = [];
    for (const [name, runs] of groups.entries()) {
        const ordered = [...runs.values()].sort((left, right) => time(left.at) - time(right.at) || left.runId.localeCompare(right.runId));
        if (ordered.length < minRuns) continue;
        const passes = ordered.filter((outcome) => outcome.status === 'pass').length;
        const fails = ordered.filter((outcome) => outcome.status === 'fail').length;
        const skips = ordered.length - passes - fails;
        let flips = 0;
        let previous: CheckStatus | null = null;
        for (const outcome of ordered) {
            if (outcome.status === 'skipped') continue;
            if (previous !== null && previous !== outcome.status) flips += 1;
            previous = outcome.status;
        }
        const verdict: FlakyVerdict =
            passes > 0 && fails > 0 ? 'flaky' : fails >= 2 ? 'repeated-failure' : fails === 1 ? 'single-failure' : passes > 0 ? 'stable' : 'skipped-only';
        checks.push({
            name,
            runs: ordered.length,
            passes,
            fails,
            skips,
            flips,
            verdict,
            confidence: confidenceOf(verdict, ordered.length, flips, fails),
            repositories: [...new Set(ordered.map((outcome) => outcome.repository).filter(Boolean))].sort((left, right) => left.localeCompare(right)),
            recent: ordered.slice(-recentLimit).map((outcome) => ({
                runId: outcome.runId,
                jobId: outcome.jobId,
                repository: outcome.repository,
                at: outcome.at,
                status: outcome.status,
            })),
        });
    }

    checks.sort((left, right) => ORDER[left.verdict] - ORDER[right.verdict] || right.fails - left.fails || left.name.localeCompare(right.name));
    const flakyCount = checks.filter((check) => check.verdict === 'flaky').length;
    if (!checks.length) {
        return {
            available: false,
            reason: `At least ${minRuns} named runs are needed per check; none of the recorded checks repeated that often.`,
            checks: [],
            flakyCount: 0,
            runs: runIds.size,
            window,
        };
    }
    return { available: true, reason: null, checks, flakyCount, runs: runIds.size, window };
};
