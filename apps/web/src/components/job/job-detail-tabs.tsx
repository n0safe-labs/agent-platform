import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ExternalLinkIcon, GitBranchIcon, GitPullRequestIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { KeyValue } from '@/components/app/kit';
import { CostChip } from '@/components/costs/cost-chip';
import { RichText } from '@/components/rich-text';
import { CopyButton } from '@/components/session/copy-button';
import type { JobDetail } from '@/components/session/use-job-session';
import { useAuth } from '@/lib/auth';
import { orpc } from '@/lib/api';
import { ROLE_LABEL, TERMINAL_STATES, TRIGGER_LABEL, duration, relativeTime } from '@/lib/format';
import { finalText, type Session } from '@/lib/session';
import { ComparePage } from './compare/compare-page';
import { CostBreakerPanel } from './observability-panels';
import { ArtifactDiff } from './artifact-diff';
import { ReviewFilesPanel } from './review-files-panel';
import type { TranscriptController } from '@/components/session/transcript-controller';

/** Changes: the files the agent edited, then the published diff with per-file patches. */
export function JobChangesTab({ job, session, controller }: { job: JobDetail; session: Session; controller: TranscriptController }) {
    return (
        <div className="grid gap-6 pb-4">
            <ReviewFilesPanel job={job} session={session} controller={controller} />
            <ArtifactDiff jobId={job.id} />
        </div>
    );
}

/** Cost: the recorded spend (not an estimate from the transcript), the usage it came from, and the run's limit. */
export function JobCostTab({ job, session, canWrite }: { job: JobDetail; session: Session; canWrite: boolean }) {
    const { isMember } = useAuth();
    const cost = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId: job.id } }), enabled: isMember, staleTime: 60_000 });
    const usage = session.usage;
    const money = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);
    const recorded = cost.data;
    const items: Array<[string, ReactNode]> = [
        ['Recorded spend', recorded ? (recorded.priced && recorded.costUsd !== null ? `${money(recorded.costUsd)} · ${recorded.provider} ${recorded.model}` : `Unpriced · ${recorded.provider} ${recorded.model}`) : 'Nothing recorded yet'],
        ['Model calls', recorded ? recorded.calls : usage?.requests ?? '—'],
        ['Prompt tokens', recorded ? recorded.inputTokens.toLocaleString('en') : usage ? usage.promptTokens.toLocaleString('en') : '—'],
        ['Completion tokens', recorded ? recorded.outputTokens.toLocaleString('en') : usage ? usage.completionTokens.toLocaleString('en') : '—'],
        ['Total tokens', recorded ? (recorded.inputTokens + recorded.outputTokens).toLocaleString('en') : usage ? usage.totalTokens.toLocaleString('en') : '—'],
        ['Attempts', `${job.attempts} of ${job.maxAttempts}`],
    ];
    return (
        <div className="grid gap-5 pb-4">
            <div className="flex flex-wrap items-center gap-2">
                <CostChip jobId={job.id} />
                <Button asChild size="xs" variant="outline"><Link to="/costs">Open the costs dashboard</Link></Button>
            </div>
            <KeyValue items={items} />
            <p className="text-xs text-muted-foreground">
                {recorded?.priced ? 'Recorded from the job’s usage events and the prices your operator configured.' : 'The token usage is recorded; a price is missing for this model, so no dollar figure is shown.'}
            </p>
            <CostBreakerPanel jobId={job.id} state={job.state} canWrite={canWrite} />
        </div>
    );
}

/** Compare: this run beside its parent (or any other job) on the full comparison page. */
export function JobCompareTab({ job, parent }: { job: JobDetail; parent: JobDetail | null }) {
    const navigate = useNavigate();
    return (
        <div className="grid gap-2 pb-4">
            <p className="text-xs text-muted-foreground">Two or three runs side by side: what ran, how long it took, what it changed, and what actually differs.</p>
            <ComparePage
                left={parent?.id}
                right={job.id}
                onSelect={(next) => void navigate({ to: '/job-compare', search: next })}
            />
        </div>
    );
}

/** Details: the full result in prose, where the run came from, and the identifiers people occasionally need to copy. */
export function JobDetailsTab({ job, session }: { job: JobDetail; session: Session }) {
    const result = (job.resultSummary ?? '').trim() || finalText(session);
    const commit = typeof job.validation?.commitSha === 'string' ? job.validation.commitSha : null;
    const live = !TERMINAL_STATES.includes(job.state);
    const items: Array<[string, ReactNode]> = [
        ['Started', relativeTime(job.startedAt ?? job.createdAt)],
        ['Started by', `${job.triggerActor ?? 'Automatic'} · ${TRIGGER_LABEL[job.trigger] ?? job.trigger}`],
        ['Role', ROLE_LABEL[job.role] ?? job.role],
        ['Repository', job.repositoryFullName],
        ['Base', job.baseRef ? <code key="base">{job.baseRef}{job.baseSha ? `@${job.baseSha.slice(0, 7)}` : ''}</code> : '—'],
        ['Duration', job.durationMs !== null ? duration(job.durationMs) : live ? 'Still running' : '—'],
        ['Job ID', <span key="job" className="inline-flex items-center gap-1"><code className="text-xs">{job.id}</code><CopyButton text={job.id} label="Copy the job ID" /></span>],
    ];
    if (job.originConversationId) {
        items.push(['Started from', <Link key="conversation" to="/chat" search={{ c: job.originConversationId }} className="underline underline-offset-4">Assistant conversation</Link>]);
    }
    if (job.failureKind) items.push(['Failure type', <span key="failure" className="inline-flex items-center gap-1"><code className="text-xs">{job.failureKind}</code><CopyButton text={job.failureKind} label="Copy the failure type" /></span>]);

    return (
        <div className="grid gap-6 pb-4">
            <section className="grid gap-2">
                <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Result</h2>
                {result ? <div className="max-w-prose"><RichText markdown={result} /></div> : <p className="text-sm text-muted-foreground">{live ? 'The agent has not written its answer yet.' : 'No result summary was recorded.'}</p>}
            </section>

            {job.pullRequestUrl || commit || job.branchName ? (
                <section className="grid gap-2">
                    <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Published</h2>
                    <ul className="grid gap-1.5 text-sm">
                        {job.pullRequestUrl ? (
                            <li className="flex flex-wrap items-center gap-2">
                                <GitPullRequestIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                                <a href={job.pullRequestUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">{job.repositoryFullName} pull request<ExternalLinkIcon className="size-3" /></a>
                            </li>
                        ) : null}
                        {job.branchName ? (
                            <li className="flex flex-wrap items-center gap-2">
                                <GitBranchIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                                <code className="text-xs">{job.branchName}</code>
                                <CopyButton text={job.branchName} label="Copy the branch name" />
                            </li>
                        ) : null}
                        {commit ? (
                            <li className="flex flex-wrap items-center gap-2">
                                <code className="text-xs">Commit {commit.slice(0, 7)}</code>
                                <CopyButton text={commit} label="Copy the commit SHA" />
                            </li>
                        ) : null}
                    </ul>
                </section>
            ) : null}

            <section className="grid gap-2">
                <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Run facts</h2>
                <KeyValue items={items} />
            </section>
        </div>
    );
}
