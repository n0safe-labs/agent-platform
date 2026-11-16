import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { CoinsIcon, FileDiffIcon, GitBranchIcon, GitForkIcon, HistoryIcon, TimerIcon, TriangleAlertIcon, UserIcon, WrenchIcon } from 'lucide-react';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@n0safe-labs/ui/components/shadcn/breadcrumb';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { StatusBadge } from '@/components/app/kit';
import { childStats } from '@/components/session/subagents';
import { compactNumber, elapsedMs, toTone, useJobCost } from '@/components/session/summary';
import { useNow, type JobDetail } from '@/components/session/use-job-session';
import { deriveEffort, headerChips, stepProgress } from '@/lib/job-view';
import { duration, ROLE_LABEL, stateMeta, TERMINAL_STATES, TRIGGER_LABEL } from '@/lib/format';
import { changeTotals, type JobEvent, type Session } from '@/lib/session';
import { cn } from '@/lib/utils';
import { LastCheckpoint } from './checkpoints';
import { useRepoConfig } from './use-repo-config';

function Meta({ icon, title, children, tone }: { icon: ReactNode; title?: string; children: ReactNode; tone?: 'err' }) {
    return (
        <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap', tone === 'err' && 'text-destructive')} title={title}>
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
 * The calm, dense top of the page: where this job sits, what state it is in, who runs it, how long, how far, and what it cost.
 * Everything optional is hidden when the events do not carry it (never a zero for an unknown).
 */
export function JobHeader({ job, parent, session, events, sessionLive, subAgents, actions, belowTitle, onOpenSubAgents }: {
    job: JobDetail;
    parent: JobDetail | null;
    session: Session;
    events: JobEvent[];
    sessionLive: boolean;
    subAgents: JobDetail[];
    actions: ReactNode;
    belowTitle?: ReactNode;
    /** The header's sub-task count opens the rail's sub-agents tab. */
    onOpenSubAgents?: () => void;
}) {
    const live = !TERMINAL_STATES.includes(job.state);
    const now = useNow(live);
    const meta = stateMeta(job);
    const { config } = useRepoConfig(job);
    const cost = useJobCost(job, session.usage);
    const effort = deriveEffort(events);
    const chips = headerChips(job, ROLE_LABEL[job.role] ?? job.role, effort);
    const steps = stepProgress(session, config?.maxSteps, sessionLive || live);
    const took = elapsedMs(job, now);
    const totals = changeTotals(session.changes);
    const stats = childStats(subAgents);
    const title = job.issueTitle ?? `${job.targetType === 'pull_request' ? 'Pull request' : 'Issue'} ${job.sourceRef}`;
    // The request and the code can be on different platforms (a Jira ticket solved in a GitHub repository).
    const split = job.sourcePlugin !== job.codePlugin || job.sourceScope !== job.repositoryFullName;
    const usage = session.usage;

    return (
        <header className="grid gap-3">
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

            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
                <div className="min-w-0 flex-1 basis-72 space-y-1.5">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">{title}</h1>
                    <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge tone={toTone(meta.tone)} pulse={meta.live}>{meta.label}</StatusBadge>
                        {job.paused ? <Badge variant="outline" className="border-warning/40 font-normal text-warning">{job.state === 'QUEUED' ? 'Paused' : 'Pause requested'}</Badge> : null}
                        {chips.map((chip) => (
                            <Badge key={chip.id} variant={chip.id === 'role' ? 'secondary' : 'outline'} title={chip.title} className="font-normal">{chip.label}</Badge>
                        ))}
                        <Badge variant="outline" className="font-normal">{job.sourcePlugin}</Badge>
                        {parent ? <Badge variant="secondary" className="font-normal">Sub-agent</Badge> : null}
                        {/* COST SLOT: the costs builder puts <CostChip jobId={job.id} /> from components/costs/cost-chip.tsx here once it exists. */}
                        {belowTitle}
                    </div>
                </div>
                {actions}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                <Meta icon={<TimerIcon />} title="Elapsed time">{took !== null ? duration(took) : '—'}{live ? <span className="text-muted-foreground"> so far</span> : null}</Meta>
                <Meta icon={<UserIcon />} title="Who started it">{job.triggerActor ?? 'Automatic'} <span className="text-muted-foreground">· {TRIGGER_LABEL[job.trigger] ?? job.trigger}</span></Meta>
                {job.branchName ? <Meta icon={<GitBranchIcon />} title={job.baseRef ? `Base ${job.baseRef}${job.baseSha ? `@${job.baseSha.slice(0, 7)}` : ''}` : 'Branch'}><code className="max-w-56 truncate">{job.branchName}</code></Meta> : null}
                {usage ? (
                    <Meta icon={<CoinsIcon />} title={`Prompt ${usage.promptTokens} · completion ${usage.completionTokens} · total ${usage.totalTokens}${usage.requests ? ` · ${usage.requests} model calls` : ''}`}>
                        {compactNumber(usage.totalTokens)} tokens{cost ? <span className="font-medium" title="Estimated from the prices your operator configured"> · ≈ {cost}</span> : null}
                    </Meta>
                ) : null}
                {session.toolCount ? <Meta icon={<WrenchIcon />}>{session.toolCount} tool call{session.toolCount === 1 ? '' : 's'}</Meta> : null}
                {session.toolErrors ? <Meta icon={<TriangleAlertIcon />} tone="err">{session.toolErrors} failed</Meta> : null}
                {totals.files ? <Meta icon={<FileDiffIcon />}>{totals.files} file{totals.files === 1 ? '' : 's'} <span className="text-success">+{totals.additions}</span> <span className="text-destructive">−{totals.deletions}</span></Meta> : null}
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
                {split ? <span className="text-muted-foreground">code in <strong className="font-medium text-foreground">{job.codePlugin}: {job.repositoryFullName}</strong></span> : null}
                <LastCheckpoint jobId={job.id} live={live} />
                <Link to="/time-travel" search={{ jobId: job.id }} className="inline-flex items-center gap-1.5 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" title="Replay this run step by step">
                    <HistoryIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />Time travel
                </Link>
            </div>

            <StepBar {...steps} />
        </header>
    );
}
