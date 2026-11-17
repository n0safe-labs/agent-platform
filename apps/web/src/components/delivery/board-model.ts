/**
 * The "what ships next" board: one pure mapping from release trains, readiness reports, previews,
 * changesets and jobs to four columns. Every card carries one reason and one next action, plus the
 * provenance of its verdict (recorded state, missing evidence, or a forecast from job evidence).
 *
 * Nothing here deploys, probes or approves anything; the page only links to the real job, pull request
 * or release, and to the detail tab that can act.
 */

import type { DataSource } from '@/components/app/data-source';
import type { Tone } from '@/components/app/kit';
import { duration, FAILURE_LABEL } from '@/lib/format';
import { isFailed, STAGE_LABEL, stagesForJob, groupReleaseTrains, type ReleaseJob, type ReleaseTrain } from '@/lib/releases';
import type { Changeset, Preview, ReadinessReport } from './api';

export const BOARD_COLUMNS = ['gate', 'failing', 'ready', 'released'] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

export const BOARD_META: Record<BoardColumn, { label: string; description: string; empty: string; tone: Tone }> = {
    gate: {
        label: 'Waiting on a gate',
        description: 'Work whose next gate has no recorded evidence yet.',
        empty: 'No gate is waiting on evidence in the loaded window.',
        tone: 'warn',
    },
    failing: {
        label: 'Failing checks',
        description: 'Jobs, previews and readiness checks that recorded a failure.',
        empty: 'Nothing recorded a failure in the loaded window.',
        tone: 'err',
    },
    ready: {
        label: 'Ready to release',
        description: 'Every gate in the loaded evidence recorded a pass.',
        empty: 'Nothing is ready to release yet.',
        tone: 'ok',
    },
    released: {
        label: 'Recently released',
        description: 'Publish or publication was recorded by a job or a changeset.',
        empty: 'No releases yet.',
        tone: 'info',
    },
};

export interface BoardAction {
    label: string;
    /** Internal route; TanStack Router resolves it. */
    to?: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
    /** External link: a pull request, a preview URL or a release page. */
    href?: string | null;
}

export interface BoardCard {
    id: string;
    column: BoardColumn;
    repository: string;
    title: string;
    /** The one reason this card is in this column. */
    reason: string;
    /** The one next action. */
    action: BoardAction;
    /** `measured` = recorded; `estimated` = forecast from evidence; `unreported` = no evidence. */
    source: DataSource;
    at: string | null;
    /** Extra recorded detail, e.g. a duration that may be "not measured". */
    meta?: string;
}

/** A release job plus the fields the board reads that the release subset does not declare. */
export type BoardJob = ReleaseJob & { waitingFor?: 'answer' | 'access' | null };

export interface BoardInput {
    trains?: ReadonlyArray<ReleaseTrain>;
    jobs?: ReadonlyArray<BoardJob>;
    readiness?: ReadonlyArray<ReadinessReport>;
    previews?: ReadonlyArray<Preview>;
    changesets?: ReadonlyArray<Changeset>;
}

/** A job's duration, or the words that say it was never measured. Never renders 0 for unknown. */
export const jobDuration = (ms: number | null | undefined): string => (ms === null || ms === undefined ? 'not measured' : duration(ms));

const newestFirst = (cards: BoardCard[]): BoardCard[] =>
    [...cards].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));

const trainAction = (train: ReleaseTrain): BoardAction => ({
    label: 'Open release train',
    to: '/releases-center',
    search: { train: train.key },
});

const pullRequestOf = (train: ReleaseTrain | undefined, pullRequest?: number | null): string | null => {
    if (!train) return null;
    if (pullRequest != null) return train.jobs.find((job) => job.pullRequestUrl?.endsWith(`/${pullRequest}`))?.pullRequestUrl ?? null;
    return train.jobs.find((job) => job.pullRequestUrl)?.pullRequestUrl ?? null;
};

const detailAction = (tab: 'readiness' | 'previews' | 'changesets', label: string): BoardAction => ({
    label,
    to: '/delivery',
    search: { tab },
});

const failureText = (job: ReleaseJob): string => {
    const stage = stagesForJob(job)[0] ?? 'build';
    const detail = job.failureMessage?.trim() || (job.failureKind ? FAILURE_LABEL[job.failureKind] ?? job.failureKind : 'no failure message recorded');
    return `${STAGE_LABEL[stage]} gate failed: ${detail}`;
};

const durationMeta = (job: ReleaseJob | undefined): string | undefined =>
    job ? `Duration ${jobDuration(job.durationMs)}` : undefined;

/**
 * The column a train belongs to. Publish evidence means the work was published; a missing publish gate is the
 * release step itself, not missing evidence, so that train is ready.
 */
export const trainColumn = (train: ReleaseTrain): BoardColumn => {
    if (train.jobs.some((job) => isFailed(job.state))) return 'failing';
    if (train.stages.find((stage) => stage.stage === 'publish')?.status === 'passed') return 'released';
    if (train.readiness.missing.some((stage) => stage !== 'publish')) return 'gate';
    return 'ready';
};

function trainCard(train: ReleaseTrain): BoardCard {
    const column = trainColumn(train);
    const failedJob = train.jobs.find((job) => isFailed(job.state));
    const publish = train.stages.find((stage) => stage.stage === 'publish');
    const pullRequest = train.jobs.find((job) => job.pullRequestUrl)?.pullRequestUrl ?? null;
    const common = {
        id: `train:${train.key}`,
        column,
        repository: train.repository,
        title: `${train.label} · ${train.repository}`,
        at: train.latestAt,
        meta: durationMeta(train.jobs[0]),
    };

    if (column === 'released') {
        return {
            ...common,
            reason: `Publish recorded in ${publish?.passed ?? 0} succeeded job${publish?.passed === 1 ? '' : 's'}`,
            action: pullRequest ? { label: 'Open pull request', href: pullRequest } : trainAction(train),
            source: 'measured',
        };
    }
    if (column === 'failing' && failedJob) {
        return {
            ...common,
            reason: failureText(failedJob),
            action: { label: 'Open failing job', to: '/jobs/$jobId', params: { jobId: failedJob.id } },
            source: 'measured',
        };
    }
    if (column === 'gate') {
        const missing = train.readiness.missing.filter((stage) => stage !== 'publish').map((stage) => STAGE_LABEL[stage]).join(', ');
        return {
            ...common,
            reason: `No recorded ${missing} evidence in the loaded jobs`,
            action: detailAction('readiness', 'Evaluate readiness'),
            source: 'unreported',
        };
    }
    const passed = train.readiness.passed.filter((stage) => stage !== 'publish').map((stage) => STAGE_LABEL[stage].toLowerCase()).join(', ');
    return {
        ...common,
        reason: `Gates recorded a pass${passed ? ` (${passed})` : ''}; publish is the next step`,
        action: pullRequest ? { label: 'Open pull request', href: pullRequest } : trainAction(train),
        // Gates are evidence from agent jobs, not a CI system's verdict.
        source: 'estimated',
    };
}

/**
 * Build every card once. Readiness reports, preview health and changesets are recorded state; release-train
 * verdicts are a forecast from job evidence; a gate with no evidence is unreported, not failed.
 */
export function buildBoard(input: BoardInput): BoardCard[] {
    const jobs = input.jobs ?? [];
    const trains = input.trains?.length ? input.trains : groupReleaseTrains(jobs);
    const { readiness = [], previews = [], changesets = [] } = input;
    const cards: BoardCard[] = [];
    const trainByRepo = new Map(trains.map((train) => [train.repository, train]));

    for (const report of readiness) {
        const train = trainByRepo.get(report.repository);
        const pullRequest = pullRequestOf(train, report.pullRequest);
        const blocked = report.checks.find((check) => check.status === 'block');
        cards.push({
            id: `readiness:${report.id}`,
            column: report.verdict === 'block' ? 'failing' : 'ready',
            repository: report.repository,
            title: `${report.repository}${report.pullRequest ? ` #${report.pullRequest}` : report.ref ? ` @ ${report.ref.slice(0, 7)}` : ''}`,
            reason: report.verdict === 'block'
                ? (blocked ? `${blocked.label}: ${blocked.detail}` : 'The readiness gate recorded a block')
                : 'Every readiness check recorded a pass',
            action: pullRequest
                ? { label: 'Open pull request', href: pullRequest }
                : train
                    ? trainAction(train)
                    : detailAction('readiness', 'Open readiness report'),
            source: 'measured',
            at: report.createdAt,
        });
    }

    for (const train of trains) cards.push(trainCard(train));

    for (const preview of previews) {
        if (preview.health !== 'unreachable' && preview.health !== 'unsafe' && preview.health !== 'unknown') continue;
        const failing = preview.health === 'unreachable' || preview.health === 'unsafe';
        cards.push({
            id: `preview:${preview.id}`,
            column: failing ? 'failing' : 'gate',
            repository: preview.repository,
            title: `${preview.repository} #${preview.pullRequest} preview`,
            reason: failing
                ? `Preview ${preview.health}: ${preview.healthDetail || 'no detail recorded'}`
                : 'Preview health has not been measured yet',
            action: detailAction('previews', 'Check preview'),
            source: failing ? 'measured' : 'unreported',
            at: preview.checkedAt ?? preview.createdAt,
        });
    }

    for (const changeset of changesets) {
        const failed = changeset.repositories.find((entry) => entry.status === 'failed');
        const firstPullRequest = changeset.repositories.find((entry) => entry.pullRequestUrl)?.pullRequestUrl ?? null;
        const common = {
            id: `changeset:${changeset.id}`,
            repository: changeset.repositories.map((entry) => entry.repository).join(', '),
            title: changeset.title,
            at: changeset.createdAt,
            meta: `${changeset.repositories.length} repositor${changeset.repositories.length === 1 ? 'y' : 'ies'}`,
        };
        if (failed || changeset.state === 'failed') {
            cards.push({
                ...common,
                column: 'failing',
                reason: failed ? `${failed.repository}: ${failed.error ?? 'publication failed'}` : 'Publication failed',
                action: firstPullRequest
                    ? { label: 'Open pull request', href: firstPullRequest }
                    : changeset.jobId
                        ? { label: 'Open changeset job', to: '/jobs/$jobId', params: { jobId: changeset.jobId } }
                        : detailAction('changesets', 'Open changesets'),
                source: 'measured',
            });
        } else if (changeset.state === 'published') {
            cards.push({
                ...common,
                column: 'released',
                reason: `All ${changeset.repositories.length} pull request${changeset.repositories.length === 1 ? '' : 's'} recorded as published`,
                action: firstPullRequest
                    ? { label: 'Open pull request', href: firstPullRequest }
                    : detailAction('changesets', 'Open changesets'),
                source: 'measured',
            });
        } else {
            const pending = changeset.repositories.filter((entry) => entry.status !== 'published').length;
            cards.push({
                ...common,
                column: 'gate',
                reason: `${pending} of ${changeset.repositories.length} repositories not published yet`,
                action: changeset.jobId
                    ? { label: 'Open changeset job', to: '/jobs/$jobId', params: { jobId: changeset.jobId } }
                    : detailAction('changesets', 'Open changesets'),
                source: 'measured',
            });
        }
    }

    const trainRepos = new Set(trains.map((train) => train.repository));
    for (const job of jobs) {
        if (job.state === 'WAITING_FOR_INPUT') {
            cards.push({
                id: `job:${job.id}`,
                column: 'gate',
                repository: job.repositoryFullName,
                title: `${job.sourceRef} · ${job.issueTitle ?? job.repositoryFullName}`,
                reason: job.waitingFor === 'access'
                    ? 'Waiting for an administrator to grant repository access'
                    : job.waitingFor === 'answer'
                        ? 'Waiting for a person to answer'
                        : 'Waiting for input',
                action: { label: 'Open job', to: '/jobs/$jobId', params: { jobId: job.id } },
                source: 'measured',
                at: job.finishedAt ?? job.startedAt ?? job.createdAt,
            });
        } else if (isFailed(job.state) && !trainRepos.has(job.repositoryFullName)) {
            cards.push({
                id: `job:${job.id}`,
                column: 'failing',
                repository: job.repositoryFullName,
                title: `${job.sourceRef} · ${job.issueTitle ?? job.repositoryFullName}`,
                reason: failureText(job),
                action: { label: 'Open failed job', to: '/jobs/$jobId', params: { jobId: job.id } },
                source: 'measured',
                at: job.finishedAt ?? job.startedAt ?? job.createdAt,
                meta: durationMeta(job),
            });
        }
    }

    return newestFirst(cards);
}

export const cardsByColumn = (cards: ReadonlyArray<BoardCard>): Record<BoardColumn, BoardCard[]> => {
    const byColumn = { gate: [], failing: [], ready: [], released: [] } as Record<BoardColumn, BoardCard[]>;
    for (const card of cards) byColumn[card.column].push(card);
    return byColumn;
};

export const countByColumn = (cards: ReadonlyArray<BoardCard>): Record<BoardColumn, number> => {
    const counts = { gate: 0, failing: 0, ready: 0, released: 0 } as Record<BoardColumn, number>;
    for (const card of cards) counts[card.column] += 1;
    return counts;
};
