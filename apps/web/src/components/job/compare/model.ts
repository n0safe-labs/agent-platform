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
 * The same rules as `differences`, for two or three jobs at once. A field is called out once when the columns do not
 * agree, so a three-way page does not repeat the same warning per pair.
 */
export function differencesAcross(jobs: readonly CompareJob[]): Difference[] {
    if (jobs.length < 2) return [];
    const found: Difference[] = [];
    const labels = jobs.map((job) => stateMeta(job).label);
    const outcomes = jobs.map((job) => (SUCCESS_STATES.has(job.state) ? 'ok' : FAILED_STATES.has(job.state) ? 'failed' : 'other'));

    if (new Set(jobs.map((job) => job.state)).size > 1) {
        const succeeded = outcomes.filter((outcome) => outcome === 'ok').length;
        const failed = outcomes.filter((outcome) => outcome === 'failed').length;
        found.push({
            label: succeeded && failed ? (succeeded === 1 ? 'One succeeded where another failed' : 'Outcomes differ') : 'State differs',
            detail: labels.map((label, index) => `Job ${index + 1} ${label.toLowerCase()}`).join(', ') + '.',
        });
    }

    const durations = jobs.flatMap((job) => (typeof job.durationMs === 'number' && job.durationMs > 0 ? [job.durationMs] : []));
    if (durations.length === jobs.length && durations.length > 1) {
        const longest = Math.max(...durations);
        const shortest = Math.min(...durations);
        const percent = Math.round((longest / shortest - 1) * 100);
        if (percent > 25) {
            found.push({
                label: `Durations differ by ${percent}%`,
                detail: jobs.map((job, index) => `Job ${index + 1} took ${duration(job.durationMs ?? 0)}`).join(', ') + '.',
            });
        }
    }

    const fileCounts = jobs.map(changedFiles);
    if (fileCounts.every((count) => count !== undefined) && new Set(fileCounts).size > 1) {
        found.push({
            label: 'Changed-file counts differ',
            detail: jobs.map((job, index) => `Job ${index + 1} changed ${fileCounts[index]} file${fileCounts[index] === 1 ? '' : 's'}`).join(', ') + '.',
        });
    }

    const providers = jobs.map(providerLabel);
    if (new Set(providers).size > 1) {
        found.push({
            label: 'Provider or model differs',
            detail: providers.map((provider, index) => `Job ${index + 1}: ${provider || 'not recorded'}`).join(', ') + '.',
        });
    }

    return found;
}

export type JobCheck = { name: string; status: 'passed' | 'failed' | 'skipped' | 'unknown'; detail?: string };

/** Check outcomes published with the job, when the validator recorded structured entries; the publication outcome is always one. */
export function checkOutcomes(job: CompareJob): JobCheck[] {
    const checks: JobCheck[] = [];
    const raw = job.validation?.checks ?? job.validation?.validationChecks;
    if (Array.isArray(raw)) {
        for (const entry of raw) {
            if (!entry || typeof entry !== 'object') continue;
            const record = entry as Record<string, unknown>;
            const name = [record.name, record.label, record.check].find((value): value is string => typeof value === 'string' && value.length > 0);
            if (!name) continue;
            const status = record.status ?? record.result;
            const ok = record.passed === true || record.ok === true || status === 'passed' || status === 'ok' || status === 'success';
            const failed = record.passed === false || record.ok === false || status === 'failed' || status === 'error' || status === 'failure';
            checks.push({ name, status: ok ? 'passed' : failed ? 'failed' : 'unknown', ...(typeof record.detail === 'string' ? { detail: record.detail } : {}) });
        }
    }
    const publication = job.validation?.publication;
    if (publication === 'published') checks.push({ name: 'Publication', status: 'passed' });
    else if (publication === 'skipped') checks.push({ name: 'Publication', status: 'skipped', ...(typeof job.validation?.publicationReason === 'string' ? { detail: job.validation.publicationReason } : {}) });
    else if (publication === 'failed') checks.push({ name: 'Publication', status: 'failed' });
    return checks;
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
