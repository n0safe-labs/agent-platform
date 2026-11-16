/** Outcome comparison for a replay: did the branch do better than the run it came from? Pure and nullable-friendly. */

export interface BranchOutcome {
    jobId: string;
    state: string;
    createdAt?: string | null;
    finishedAt?: string | null;
    durationMs?: number | null;
    costUsd?: number | null;
    failureKind?: string | null;
    resultSummary?: string | null;
    branchName?: string | null;
}

export type BranchVerdict = 'improved' | 'regressed' | 'mixed' | 'same' | 'inconclusive';

export interface BranchComparison {
    base: BranchOutcome;
    branch: BranchOutcome;
    verdict: BranchVerdict;
    success: { base: boolean; branch: boolean };
    durationDeltaMs: number | null;
    costDeltaUsd: number | null;
    changes: string[];
}

const succeeded = (outcome: BranchOutcome): boolean => outcome.state === 'SUCCEEDED';
const finite = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const delta = (base: number | null, branch: number | null): number | null => (base === null || branch === null ? null : Math.round((branch - base) * 1_000_000) / 1_000_000);

/** Success matters first; among successful runs, cheaper and faster both count. An unfinished branch is inconclusive. */
export const compareBranchOutcomes = (base: BranchOutcome, branch: BranchOutcome): BranchComparison => {
    if (!base?.jobId || !branch?.jobId) throw new TypeError('both outcomes need a jobId');
    const baseOk = succeeded(base);
    const branchOk = succeeded(branch);
    const durationDeltaMs = delta(finite(base.durationMs), finite(branch.durationMs));
    const costDeltaUsd = delta(finite(base.costUsd), finite(branch.costUsd));
    const changes: string[] = [];

    if (baseOk !== branchOk) changes.push(branchOk ? 'The branch succeeded where the original did not.' : 'The branch failed where the original succeeded.');
    if (durationDeltaMs !== null && durationDeltaMs !== 0) changes.push(`The branch is ${formatDuration(Math.abs(durationDeltaMs))} ${durationDeltaMs < 0 ? 'faster' : 'slower'}.`);
    if (costDeltaUsd !== null && Math.abs(costDeltaUsd) >= 0.005) changes.push(`The branch costs ${costDeltaUsd < 0 ? 'less' : 'more'} by $${Math.abs(costDeltaUsd).toFixed(2)}.`);
    if (branch.failureKind && branch.failureKind !== base.failureKind) changes.push(`The failure changed to ${branch.failureKind}.`);

    if (branch.state === 'RUNNING' || branch.state === 'QUEUED') {
        return { base, branch, verdict: 'inconclusive', success: { base: baseOk, branch: branchOk }, durationDeltaMs, costDeltaUsd, changes: [...changes, 'The branch has not finished yet.'] };
    }
    if (baseOk !== branchOk) {
        return { base, branch, verdict: branchOk ? 'improved' : 'regressed', success: { base: baseOk, branch: branchOk }, durationDeltaMs, costDeltaUsd, changes };
    }
    if (!baseOk && !branchOk) {
        return { base, branch, verdict: branch.failureKind !== base.failureKind ? 'mixed' : 'same', success: { base: false, branch: false }, durationDeltaMs, costDeltaUsd, changes };
    }

    const faster = durationDeltaMs !== null && durationDeltaMs < 0;
    const slower = durationDeltaMs !== null && durationDeltaMs > 0;
    const cheaper = costDeltaUsd !== null && costDeltaUsd < -0.005;
    const pricier = costDeltaUsd !== null && costDeltaUsd > 0.005;
    const verdict: BranchVerdict = (faster || cheaper) && !slower && !pricier ? 'improved' : (slower || pricier) && !faster && !cheaper ? 'regressed' : faster || cheaper || slower || pricier ? 'mixed' : 'same';
    return { base, branch, verdict, success: { base: true, branch: true }, durationDeltaMs, costDeltaUsd, changes };
};

export function formatDuration(ms: number): string {
    if (ms < 1_000) return `${Math.round(ms)} ms`;
    if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
    return `${(ms / 60_000).toFixed(1)} min`;
}
