import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { duration, stateMeta } from '@/lib/format';

export type CompareJob = InferContractRouterOutputs<AppContract>['agentJobs']['get']['job'];

export type Difference = { label: string; detail: string };

const FAILED_STATES = new Set(['FAILED', 'TIMED_OUT']);
const SUCCESS_STATES = new Set(['SUCCEEDED']);

/** Files the job changed, as published in `validation` (loose JSON: only a number counts). */
export function changedFiles(job: CompareJob): number | undefined {
    return typeof job.validation?.changedFiles === 'number' ? job.validation.changedFiles : undefined;
}

/** `provider · model`, or '' when the job recorded neither. */
export function providerLabel(job: Pick<CompareJob, 'agentProvider' | 'agentModel'>): string {
    return [job.agentProvider, job.agentModel].filter(Boolean).join(' · ');
}

/** What went wrong, in the same words as the rest of the dashboard. */
export function failureText(job: CompareJob): string | null {
    if (!job.failureKind && !job.failureMessage) return null;
    return job.failureMessage ?? job.failureKind;
}

/**
 * The differences worth a person's attention: a different outcome or state, a run more than 25% longer,
 * a different number of changed files, or another provider/model. Nothing else is a difference.
 */
export function differences(left: CompareJob, right: CompareJob): Difference[] {
    const found: Difference[] = [];
    const leftState = stateMeta(left).label;
    const rightState = stateMeta(right).label;
    const leftSucceeded = SUCCESS_STATES.has(left.state);
    const rightSucceeded = SUCCESS_STATES.has(right.state);
    const leftFailed = FAILED_STATES.has(left.state);
    const rightFailed = FAILED_STATES.has(right.state);

    if (left.state !== right.state) {
        if ((leftSucceeded && rightFailed) || (leftFailed && rightSucceeded)) {
            found.push({
                label: 'One succeeded, the other failed',
                detail: `Left ${leftState.toLowerCase()}, right ${rightState.toLowerCase()}.`,
            });
        } else {
            found.push({ label: 'State differs', detail: `Left ${leftState.toLowerCase()}, right ${rightState.toLowerCase()}.` });
        }
    }

    if (left.durationMs !== null && right.durationMs !== null && left.durationMs > 0 && right.durationMs > 0) {
        const longer = Math.max(left.durationMs, right.durationMs);
        const shorter = Math.min(left.durationMs, right.durationMs);
        const percent = Math.round((longer / shorter - 1) * 100);
        if (percent > 25) {
            found.push({
                label: `Duration differs by ${percent}%`,
                detail: `Left took ${duration(left.durationMs)}, right took ${duration(right.durationMs)}.`,
            });
        }
    }

    const leftFiles = changedFiles(left);
    const rightFiles = changedFiles(right);
    if (leftFiles !== undefined && rightFiles !== undefined && leftFiles !== rightFiles) {
        found.push({
            label: 'Changed-file count differs',
            detail: `Left changed ${leftFiles} file${leftFiles === 1 ? '' : 's'}, right changed ${rightFiles} file${rightFiles === 1 ? '' : 's'}.`,
        });
    }

    const leftProvider = providerLabel(left);
    const rightProvider = providerLabel(right);
    if (leftProvider !== rightProvider) {
        found.push({
            label: 'Provider or model differs',
            detail: `${leftProvider || 'not recorded'} vs ${rightProvider || 'not recorded'}.`,
        });
    }

    return found;
}

/**
 * Notes that only make sense for some roles: whether anything was published, and what that role does with a run.
 * The role sentence is always known; publication reasons come from `validation`.
 */
export function roleNotes(job: CompareJob): string[] {
    const notes: string[] = [];
    const reason = job.validation?.publicationReason;
    if (job.validation?.publication === 'skipped' && typeof reason === 'string' && reason) {
        notes.push(`Nothing was published: ${reason}`);
    }

    switch (job.role) {
        case 'code_reviewer':
            notes.push('Reviews read the change and report findings; they publish no branch of their own.');
            break;
        case 'qa_tester':
            notes.push('Test runs verify the change; they publish no branch of their own.');
            break;
        case 'issue_triage':
            notes.push('Triage classifies the request and suggests next steps; it publishes nothing.');
            break;
        case 'investigator':
            notes.push('Investigations report findings; they publish no branch of their own.');
            break;
        default:
            if (job.pullRequestUrl) notes.push('Published a branch and a pull request.');
            else notes.push('No branch or pull request was published.');
    }

    return notes;
}
