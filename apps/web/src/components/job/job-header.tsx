import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { BoxesIcon, ExternalLinkIcon, FileDiffIcon, GitBranchIcon, GitForkIcon, HistoryIcon, MessageSquareTextIcon, TimerIcon, TriangleAlertIcon } from 'lucide-react';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@n0safe-labs/ui/components/shadcn/breadcrumb';
import { ConnectionBadge, type ConnectionState } from '@/components/app/data-source';
import { CostChip } from '@/components/costs/cost-chip';
import { StatusBadge } from '@/components/app/kit';
import { childStats } from '@/components/session/subagents';
import { elapsedMs, toTone } from '@/components/session/summary';
import { useNow, type JobDetail } from '@/components/session/use-job-session';
import { stepProgress } from '@/lib/job-view';
import { duration, FAILURE_LABEL, stateMeta, TERMINAL_STATES } from '@/lib/format';
import { changeTotals, type Session } from '@/lib/session';
import { cn } from '@/lib/utils';
import { LastCheckpoint } from './checkpoints';
import { useRepoConfig } from './use-repo-config';

function Meta({ icon, title, children, tone }: { icon: ReactNode; title?: string; children: ReactNode; tone?: 'err' }) {
    return (
        <span className={cn('inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap', tone === 'err' && 'text-destructive')} title={title}>
            <span className="text-muted-foreground [&_svg]:size-3.5" aria-hidden="true">{icon}</span>
            {children}
        </span>
    );
}

/** Tool calls (or model calls) against the step cap; an indeterminate bar only while running with no known cap. */
function StepBar({ used, max, ratio, indeterminate, basis }: ReturnType<typeof stepProgress>) {
    if (ratio === null && !indeterminate) return null;
    const label = max ? `${used} of ${max} steps` : `${used} ${basis}`;
    return (
        <div className="grid gap-1" role="group" aria-label="Step progress">
            <div className="flex items-baseline justify-between gap-3 text-[11px] text-muted-foreground">
                <span>{label}{max ? ` (${basis})` : ''}</span>
                {ratio !== null ? <span className="tabular-nums">{Math.round(ratio * 100)}%</span> : null}
            </div>
            <div
                className="h-1.5 overflow-hidden rounded-full bg-muted"
                {...(ratio !== null ? { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': max ?? 0, 'aria-valuenow': used } : { 'aria-hidden': true })}
            >
                {ratio !== null ? (
                    <div className={cn('h-full rounded-full transition-[width] motion-reduce:transition-none', ratio >= 0.9 ? 'bg-warning' : 'bg-info')} style={{ width: `${Math.max(2, ratio * 100)}%` }} />
                ) : (
                    <div className="h-full w-full animate-pulse rounded-full bg-info/40 motion-reduce:animate-none" />
                )}
            </div>
        </div>
    );
}

/**
 * The one header: the outcome (what changed, the draft pull request, the branch) before anything else, then the state, the
 * repository, how long, what it cost, and how the page is connected. The actions node carries exactly one primary action and
 * an overflow menu; everything else lives there. Members the events do not carry are hidden, never shown as zero.
 */
export function JobHeader({ job, parent, session, sessionLive, subAgents, connection, actions, onOpenSubAgents }: {
    job: JobDetail;
    parent: JobDetail | null;
    session: Session;
    sessionLive: boolean;
    subAgents: JobDetail[];
    /** Real stream health from the page's SSE monitor; absent means the header shows no connection claim. */
    connection?: { state: ConnectionState; lastEventAt: string | null } | undefined;
    actions: ReactNode;
    /** The header's sub-task count opens the rail's sub-agents tab. */
    onOpenSubAgents?: () => void;
}) {
    const live = !TERMINAL_STATES.includes(job.state);
    const now = useNow(live);
    const meta = stateMeta(job);
    const { config } = useRepoConfig(job);
    const steps = stepProgress(session, config?.maxSteps, sessionLive || live);
    const took = elapsedMs(job, now);
    const totals = changeTotals(session.changes);
    const stats = childStats(subAgents);
    const title = job.issueTitle ?? `${job.targetType === 'pull_request' ? 'Pull request' : 'Issue'} ${job.sourceRef}`;
    const waiting = job.state === 'WAITING_FOR_INPUT';
    const failed = job.state === 'FAILED' || job.state === 'TIMED_OUT' || job.state === 'CANCELLED';
    const failureLabel = FAILURE_LABEL[job.failureKind ?? ''] ?? (job.state === 'CANCELLED' ? 'Cancelled' : 'The run did not finish');

    return (
        <header className="grid gap-2.5">
            <Breadcrumb>
                <BreadcrumbList>
                    <BreadcrumbItem><BreadcrumbLink asChild><Link to="/">Jobs</Link></BreadcrumbLink></BreadcrumbItem>
                    {parent ? (
                        <>
                            <BreadcrumbSeparator />
                            <BreadcrumbItem><BreadcrumbLink asChild><Link to="/jobs/$jobId" params={{ jobId: parent.id }}>Sub-agent of {parent.sourceRef}{parent.issueTitle ? ` · ${parent.issueTitle}` : ''}</Link></BreadcrumbLink></BreadcrumbItem>
                        </>
                    ) : null}
                    <BreadcrumbSeparator />
                    <BreadcrumbItem><BreadcrumbPage>{job.sourceRef}</BreadcrumbPage></BreadcrumbItem>
                </BreadcrumbList>
            </Breadcrumb>

            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
                <div className="grid min-w-0 gap-1.5">
                    <h1 className="min-w-0 text-xl font-semibold leading-tight tracking-tight sm:text-2xl">{title}</h1>

                    {/* Outcome first: what the run produced, before its machine state. */}
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                        {failed ? (
                            <span className="inline-flex items-center gap-1.5 font-medium text-destructive">
                                <TriangleAlertIcon className="size-4" aria-hidden="true" />{failureLabel}
                            </span>
                        ) : null}
                        {waiting ? (
                            <span className="inline-flex items-center gap-1.5 font-medium">
                                <MessageSquareTextIcon className="size-4 text-warning" aria-hidden="true" />{job.waitingFor === 'access' ? 'Waiting for repository access' : 'Waiting for your answer'}
                            </span>
                        ) : null}
                        {totals.files ? (
                            <span className="inline-flex items-center gap-1.5">
                                <FileDiffIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                <strong className="font-medium">{totals.files} file{totals.files === 1 ? '' : 's'} changed</strong>
                                <span className="text-success tabular-nums">+{totals.additions}</span>
                                <span className="text-destructive tabular-nums">−{totals.deletions}</span>
                            </span>
                        ) : null}
                        {job.pullRequestUrl ? (
                            <a href={job.pullRequestUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                                <GitForkIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />Draft pull request<ExternalLinkIcon className="size-3" aria-hidden="true" />
                            </a>
                        ) : null}
                        {job.branchName ? (
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                                <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <code className="max-w-56 truncate text-xs" title={job.branchName}>{job.branchName}</code>
                            </span>
                        ) : null}
                        {!failed && !waiting && !live && !totals.files && !job.pullRequestUrl ? (
                            <span className="text-muted-foreground">Finished without code changes</span>
                        ) : null}
                    </div>

                    {/* State, then where it ran, how long, what it cost, and how fresh the page is. */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                        <StatusBadge tone={toTone(meta.tone)} pulse={meta.live}>{meta.label}</StatusBadge>
                        {job.paused ? <span className="text-warning">{job.state === 'QUEUED' ? 'Paused' : 'Pause requested'}</span> : null}
                        {connection ? <ConnectionBadge state={connection.state} lastEventAt={connection.lastEventAt} now={now} /> : null}
                        <Meta icon={<BoxesIcon />} title="Repository"><span className="max-w-[60vw] truncate lg:max-w-80">{job.codePlugin}: {job.repositoryFullName}</span></Meta>
                        <Meta icon={<TimerIcon />} title="Elapsed time">{took !== null ? duration(took) : 'Not started'}{live && took !== null ? <span className="text-muted-foreground"> so far</span> : null}</Meta>
                        <CostChip jobId={job.id} />
                        {stats.total ? (
                            onOpenSubAgents ? (
                                <button type="button" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" title="Open the sub-agents tab" onClick={onOpenSubAgents}>
                                    <span className="text-muted-foreground [&_svg]:size-3.5" aria-hidden="true"><GitForkIcon /></span>
                                    {stats.done} of {stats.total} sub-tasks done
                                </button>
                            ) : (
                                <Meta icon={<GitForkIcon />}>{stats.done} of {stats.total} sub-tasks done</Meta>
                            )
                        ) : null}
                        <LastCheckpoint jobId={job.id} live={live} />
                        <Link to="/time-travel" search={{ jobId: job.id }} className="inline-flex items-center gap-1.5 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" title="Replay this run step by step">
                            <HistoryIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />Time travel
                        </Link>
                    </div>
                </div>
                <div className="flex shrink-0 items-center gap-2 max-lg:w-full">{actions}</div>
            </div>

            <StepBar {...steps} />
        </header>
    );
}
