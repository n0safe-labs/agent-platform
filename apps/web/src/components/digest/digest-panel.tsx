/**
 * The digest panel: activity by project, failures, cost and pending decisions built from the same
 * jobs, costs and approval queries the rest of the dashboard uses. It runs on demand and never sends
 * a notification or takes a decision.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangleIcon, CheckCircle2Icon, DownloadIcon, InboxIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { ListSkeleton, Notice, Stat, StatusBadge, toast } from '@/components/app/kit';
import { buildQueue } from '@/components/approvals/queue';
import { downloadTextFile } from '@/components/assistant/download';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { FAILURE_LABEL, relativeTime } from '@/lib/format';
import { buildDigest, digestToMarkdown, DIGEST_PERIOD_LABEL, type DigestPeriod } from '@/lib/digest';
import { formatUsd } from '@/lib/observability';
import { cn } from '@/lib/utils';

export interface DigestPanelProps {
    period: DigestPeriod;
    onPeriodChange?: (period: DigestPeriod) => void;
    className?: string;
}

export function DigestPanel({ period, onPeriodChange, className }: DigestPanelProps) {
    const { isMember, isAdmin } = useAuth();
    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 100, sortBy: 'createdAt', sortOrder: 'desc' } }),
        enabled: isMember,
        refetchInterval: 60_000,
    });
    const costs = useQuery({
        ...orpc.costs.overview.queryOptions({ input: { period: period === 'day' ? 'today' : 'week' } }),
        enabled: isMember,
        refetchInterval: 60_000,
    });
    const repositories = useQuery({
        ...orpc.projects.listAccessRequests.queryOptions({ input: { status: 'pending' } }),
        enabled: isMember && isAdmin,
        refetchInterval: 30_000,
    });
    const capabilities = useQuery({
        ...orpc.capabilities.overview.queryOptions({ input: {} }),
        enabled: isMember,
        refetchInterval: 30_000,
    });
    const people = useQuery({
        ...orpc.auth.requestsList.queryOptions({ input: {} }),
        enabled: isMember && isAdmin,
        refetchInterval: 30_000,
    });
    const environments = useQuery({
        ...orpc.environments.overview.queryOptions({ input: {} }),
        enabled: isMember,
        refetchInterval: 30_000,
    });

    const decisions = useMemo(
        () =>
            buildQueue({
                repositories: repositories.data?.requests,
                capabilities: capabilities.data?.requests,
                people: people.data?.requests,
                environments: environments.data?.requests,
                grants: capabilities.data?.grants,
                catalog: capabilities.data?.catalog,
            }),
        [repositories.data, capabilities.data, people.data, environments.data],
    );

    const digest = useMemo(
        () => buildDigest({ period, jobs: jobs.data?.jobs, costs: costs.data, decisions, jobLimit: 100 }),
        [period, jobs.data, costs.data, decisions],
    );

    const loading = jobs.isLoading || costs.isLoading;
    const currency = costs.data?.currency ?? 'USD';

    const exportMarkdown = () => {
        downloadTextFile(`digest-${period}-${digest.until.slice(0, 10)}.md`, digestToMarkdown(digest));
        toast.success('Digest exported as Markdown');
    };

    return (
        <div className={cn('grid gap-4', className)}>
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <p className="font-medium">{digest.title}</p>
                    <p className="text-xs text-muted-foreground">
                        {period === 'day' ? 'Last 24 hours' : 'Last 7 days'} · {digest.since.slice(0, 16).replace('T', ' ')} → {digest.until.slice(0, 16).replace('T', ' ')} UTC
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                    {onPeriodChange ? (
                        <div className="flex rounded-md border p-0.5" role="group" aria-label="Digest period">
                            {(['day', 'week'] as const).map((value) => (
                                <Button
                                    key={value}
                                    size="sm"
                                    variant={period === value ? 'secondary' : 'ghost'}
                                    aria-pressed={period === value}
                                    onClick={() => onPeriodChange(value)}
                                >
                                    {DIGEST_PERIOD_LABEL[value]}
                                </Button>
                            ))}
                        </div>
                    ) : null}
                    <Button size="sm" variant="outline" onClick={exportMarkdown} disabled={loading}>
                        <DownloadIcon />Export Markdown
                    </Button>
                </div>
            </div>

            {!isMember ? <Notice tone="warn" title="Sign in to build a digest">The digest reads jobs, costs and approval requests, so it needs a workspace session.</Notice> : null}
            {jobs.isError ? <Notice tone="err" title="Could not load jobs">{jobs.error.message}</Notice> : null}
            {costs.isError ? <Notice tone="err" title="Could not load costs">{costs.error.message} The rest of the digest still reflects the jobs it could read.</Notice> : null}
            {digest.sourceTruncated ? (
                <Notice tone="info" title="Newest 100 jobs only">Older jobs inside the window may be missing from the activity and failure totals.</Notice>
            ) : null}

            {loading ? (
                <ListSkeleton rows={4} />
            ) : (
                <>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <Stat label="Jobs" value={digest.activity.total} />
                        <Stat label="Failures" value={digest.activity.failed} tone={digest.activity.failed > 0 ? 'err' : 'ok'} />
                        <Stat label="Cost" value={digest.cost ? formatUsd(digest.cost.totals.costUsd, currency) : '—'} />
                        <Stat label="Pending decisions" value={digest.decisions.pending} tone={digest.decisions.pending > 0 ? 'warn' : 'ok'} />
                    </div>

                    <div className="grid gap-4 lg:grid-cols-2">
                        <section className="rounded-lg border bg-card">
                            <h3 className="border-b px-3 py-2 text-sm font-medium">Activity by project</h3>
                            {digest.projects.length ? (
                                <ul className="divide-y">
                                    {digest.projects.slice(0, 8).map((project) => (
                                        <li key={project.project} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                                            <span className="min-w-0 flex-1 truncate font-medium">{project.project}</span>
                                            <Badge variant="secondary">{project.total} job{project.total === 1 ? '' : 's'}</Badge>
                                            {project.succeeded ? <span className="text-xs text-success">{project.succeeded} succeeded</span> : null}
                                            {project.failed ? <span className="text-xs text-destructive">{project.failed} failed</span> : null}
                                            {project.running ? <span className="text-xs text-info">{project.running} running</span> : null}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="px-3 py-4 text-sm text-muted-foreground">No job started in this window.</p>
                            )}
                        </section>

                        <section className="rounded-lg border bg-card">
                            <h3 className="border-b px-3 py-2 text-sm font-medium">Failures</h3>
                            {digest.failures.length ? (
                                <ul className="divide-y">
                                    {digest.failures.map((failure) => (
                                        <li key={failure.kind} className="grid gap-1 px-3 py-2 text-sm">
                                            <div className="flex items-center gap-2">
                                                <AlertTriangleIcon className="size-4 text-destructive" aria-hidden="true" />
                                                <span className="min-w-0 flex-1 truncate font-medium">{FAILURE_LABEL[failure.kind] ?? failure.kind}</span>
                                                <Badge variant="secondary">{failure.count}</Badge>
                                            </div>
                                            <p className="truncate text-xs text-muted-foreground">{(failure.examples ?? []).join(', ') || 'No example recorded'}</p>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                                    <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" />No failure in this window.
                                </p>
                            )}
                        </section>
                    </div>

                    <div className="grid gap-4 lg:grid-cols-2">
                        <section className="rounded-lg border bg-card">
                            <h3 className="border-b px-3 py-2 text-sm font-medium">Pending decisions</h3>
                            {digest.decisions.pending ? (
                                <div className="grid gap-2 px-3 py-3 text-sm">
                                    <p>{digest.decisions.pending} waiting for someone.</p>
                                    <div className="flex flex-wrap gap-1.5">
                                        {digest.decisions.byType.map((entry) => (
                                            <Badge key={entry.type} variant="secondary">{entry.count} {entry.label.toLowerCase()}</Badge>
                                        ))}
                                    </div>
                                    {digest.decisions.highRisk ? <p className="text-xs text-destructive">{digest.decisions.highRisk} high or critical risk.</p> : null}
                                    {digest.decisions.oldestAt ? <p className="text-xs text-muted-foreground">Oldest waiting since {relativeTime(digest.decisions.oldestAt)}.</p> : null}
                                    <Button asChild size="sm" variant="outline" className="w-fit">
                                        <Link to="/approvals"><InboxIcon />Open the inbox</Link>
                                    </Button>
                                </div>
                            ) : (
                                <p className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                                    <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" />Nothing pending.
                                </p>
                            )}
                        </section>

                        <section className="rounded-lg border bg-card">
                            <h3 className="border-b px-3 py-2 text-sm font-medium">Cost by project</h3>
                            {digest.cost ? (
                                <div className="grid gap-2 px-3 py-3 text-sm">
                                    <p>
                                        {formatUsd(digest.cost.totals.costUsd, currency)} across {digest.cost.totals.jobs} job{digest.cost.totals.jobs === 1 ? '' : 's'}
                                        {digest.cost.totals.unpricedJobs ? ` · ${digest.cost.totals.unpricedJobs} without a known price` : ''}.
                                    </p>
                                    {digest.cost.topProjects.length ? (
                                        <ul className="grid gap-1">
                                            {digest.cost.topProjects.map((project) => (
                                                <li key={project.scope} className="flex flex-wrap items-center gap-2">
                                                    <span className="min-w-0 flex-1 truncate">{project.scope}</span>
                                                    <span className="tabular-nums">{formatUsd(project.costUsd, currency)}</span>
                                                    <StatusBadge tone={project.state === 'over' ? 'err' : project.state === 'warn' ? 'warn' : 'ok'}>
                                                        {project.percent === null ? `${project.jobs} job${project.jobs === 1 ? '' : 's'}` : `${project.percent}% of budget`}
                                                    </StatusBadge>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : <p className="text-xs text-muted-foreground">No project spend in this period.</p>}
                                </div>
                            ) : (
                                <p className="px-3 py-4 text-sm text-muted-foreground">Cost data unavailable.</p>
                            )}
                        </section>
                    </div>
                </>
            )}
        </div>
    );
}
