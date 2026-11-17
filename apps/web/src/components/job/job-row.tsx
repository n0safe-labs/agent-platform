import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { BellIcon, ChevronRightIcon, EllipsisIcon, ExternalLinkIcon, GitForkIcon, GitPullRequestIcon, LinkIcon, MessageSquareTextIcon, PinIcon, RotateCcwIcon, ShieldCheckIcon, SparklesIcon, SquareIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { ConfirmDialog, StatusBadge, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { invalidateRouters, orpc } from '@/lib/api';
import { jobQuestion, openAssistant } from '@/lib/assistant';
import { useAuth } from '@/lib/auth';
import { duration, TERMINAL_STATES, stateMeta } from '@/lib/format';
import { densityRowClass, type JobDensity } from '@/lib/job-density';
import { costView, jobOutcome, nextAction } from '@/lib/job-list';
import type { JobTreeRow } from '@/lib/job-tree';
import { cn } from '@/lib/utils';

export type JobRow = InferContractRouterOutputs<AppContract>['agentJobs']['list']['jobs'][number];

const titleOf = (job: JobRow): string => job.issueTitle ?? `${job.targetType === 'pull_request' ? 'Pull request' : 'Issue'} ${job.sourceRef}`;

const money = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);

/** Recorded cost for one row, from that job's own usage; an unpriced run says so instead of showing zero. */
function CostCell({ jobId }: { jobId: string }) {
    const { isMember } = useAuth();
    const cost = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId } }), enabled: isMember, staleTime: 60_000, retry: false });
    const view = costView(cost.data);
    if (cost.isLoading) return <span className="text-muted-foreground tabular-nums" aria-label="Cost loading">…</span>;
    if (view.source === 'unreported') {
        return <DataSourceBadge source="unreported" detail={cost.data ? 'Usage was recorded for this job, but no price is configured for its model.' : 'No usage was reported for this job. That is not zero.'} />;
    }
    const detail = cost.data ? `${cost.data.provider} ${cost.data.model} · ${cost.data.calls} model call${cost.data.calls === 1 ? '' : 's'} · recorded from usage and configured prices` : undefined;
    return <span className="tabular-nums" title={detail}>{money(view.costUsd ?? 0)}</span>;
}

const GRID = 'sm:grid-cols-[1.5rem_minmax(0,2fr)_auto_minmax(0,1fr)_4rem_5.5rem_auto_1.75rem]';

/** One job as a compact command row: what it is, its state, where it ran, how long, what it cost, and the one next move. */
function JobRowItem({ row, tree, density, collapsed, onToggleCollapse, childCount, watched, pinned, onTogglePin, selected, onToggle }: {
    row: JobTreeRow<JobRow>;
    tree: boolean;
    density: JobDensity;
    collapsed: boolean;
    onToggleCollapse: (id: string) => void;
    childCount: number;
    watched: boolean;
    pinned: boolean;
    onTogglePin: (job: JobRow) => void;
    selected: boolean;
    onToggle: (id: string) => void;
}) {
    const job = row.job;
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { canWrite } = useAuth();
    const meta = stateMeta(job);
    const outcome = jobOutcome(job);
    const action = nextAction(job);
    const title = titleOf(job);
    const open = () => void navigate({ to: '/jobs/$jobId', params: { jobId: job.id } });
    const refresh = () => void invalidateRouters(queryClient, 'agentJobs');
    const retry = useMutation(orpc.agentJobs.retry.mutationOptions({ onSuccess: () => { toast.success('Retry queued'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const stop = useMutation(orpc.agentJobs.cancel.mutationOptions({ onSuccess: () => { toast.success('Cancelling…'); refresh(); }, onError: (error) => toast.error(error.message) }));

    const primary = (() => {
        if (!action) return null;
        // The label is for wide rows; on a phone the icon, its name and its tooltip carry the action.
        const label = <span className="hidden sm:inline">{action.label}</span>;
        switch (action.kind) {
            case 'retry':
                return <Button size="xs" variant="outline" aria-label={action.label} disabled={!canWrite || retry.isPending} onClick={(event) => { event.stopPropagation(); retry.mutate({ jobId: job.id }); }} title="Run this job again"><RotateCcwIcon />{label}</Button>;
            case 'stop':
                return (
                    <span onClick={(event) => event.stopPropagation()}>
                        <ConfirmDialog title="Stop this job?" description="The agent stops where it is. Work it did not publish is lost." confirmLabel="Stop the job" destructive onConfirm={() => stop.mutate({ jobId: job.id })}>
                            <Button size="xs" variant="outline" className="text-destructive hover:text-destructive" aria-label={action.label} disabled={!canWrite || stop.isPending} title="Stop this job"><SquareIcon />{label}</Button>
                        </ConfirmDialog>
                    </span>
                );
            case 'open_pr':
                return (
                    <Button asChild size="xs" variant="outline" onClick={(event) => event.stopPropagation()}>
                        <a href={job.pullRequestUrl ?? '#'} target="_blank" rel="noreferrer" aria-label={action.label} title="Open the pull request"><GitPullRequestIcon />{label}<ExternalLinkIcon className="size-3" /></a>
                    </Button>
                );
            case 'answer':
            case 'approve': {
                const Icon = action.kind === 'approve' ? ShieldCheckIcon : MessageSquareTextIcon;
                return (
                    <Button asChild size="xs" variant={action.kind === 'approve' ? 'default' : 'outline'} onClick={(event) => event.stopPropagation()}>
                        <Link to="/jobs/$jobId" params={{ jobId: job.id }} aria-label={action.label} title={action.kind === 'approve' ? 'This job waits for an administrator’s approval' : 'This job waits for your answer'}><Icon />{label}</Link>
                    </Button>
                );
            }
        }
    })();

    return (
        <div
            role="row"
            tabIndex={0}
            aria-label={`${title}, ${meta.label}`}
            className={cn('flex flex-col border-b px-3 last:border-b-0 hover:bg-muted/40 focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:grid sm:items-center sm:gap-x-3', GRID, densityRowClass(density))}
            onClick={open}
            onKeyDown={(event) => {
                // Only the row itself opens: Enter belongs to a focused button inside it. Modified keys stay the browser's.
                if (event.target !== event.currentTarget || event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                open();
            }}
        >
            <div role="presentation" className="flex min-w-0 items-center gap-2 sm:contents">
                <span role="cell" className="flex shrink-0 items-center" onClick={(event) => event.stopPropagation()}>
                    <Checkbox checked={selected} onCheckedChange={() => onToggle(job.id)} aria-label={`Select ${title}`} />
                </span>
                <span role="cell" className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: row.depth * 16 }}>
                        {tree && childCount ? (
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                className="size-5 shrink-0"
                                aria-label={collapsed ? `Expand sub-agents of ${title}` : `Collapse sub-agents of ${title}`}
                                aria-expanded={!collapsed}
                                onClick={(event) => { event.stopPropagation(); onToggleCollapse(job.id); }}
                                onKeyDown={(event) => event.stopPropagation()}
                            >
                                <ChevronRightIcon className={cn('size-3.5 transition-transform', !collapsed && 'rotate-90')} />
                            </Button>
                        ) : null}
                        <span className="truncate font-medium" title={title}>{title}</span>
                        {watched ? <BellIcon className="size-3.5 shrink-0 text-info" aria-label="Watched" /> : null}
                        {pinned ? <PinIcon className="size-3.5 shrink-0 text-warning" aria-label="Pinned" /> : null}
                        {job.parentJobId && !row.parentOutside ? <Badge variant="secondary" className="shrink-0 gap-1 font-normal"><GitForkIcon className="size-3" />Sub-agent</Badge> : null}
                        {row.parentOutside && job.parentJobId ? (
                            <Link to="/jobs/$jobId" params={{ jobId: job.parentJobId }} className="shrink-0 rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-[11px] font-normal text-warning hover:underline" title={`Parent job ${job.parentJobId}`} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                                Parent outside this page
                            </Link>
                        ) : null}
                        {childCount ? <Badge variant="outline" className="shrink-0 font-normal" title="Sub-agents it started">{childCount}</Badge> : null}
                    </span>
                    {outcome ? <span className="mt-0.5 hidden truncate text-xs text-muted-foreground sm:block" title={outcome}>{outcome}</span> : null}
                </span>
                <span role="cell" className="shrink-0">
                    <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                </span>
            </div>

            <div role="presentation" className="flex min-w-0 items-center gap-2 sm:contents">
                <span role="cell" className="min-w-0 flex-1 text-xs text-muted-foreground sm:text-sm" title={`${job.repositoryFullName} · ${job.sourceRef}${job.agentProvider ? ` · ${job.agentProvider} ${job.agentModel ?? ''}` : ''}`}>
                    <span className="truncate sm:block">{job.repositoryFullName}</span>
                    <span className="hidden truncate lg:block">{job.sourceRef}</span>
                </span>
                <span role="cell" className="shrink-0 text-xs text-muted-foreground tabular-nums" title={job.startedAt ?? undefined}>
                    {job.durationMs !== null ? duration(job.durationMs) : job.startedAt && !TERMINAL_STATES.includes(job.state) ? duration(Date.now() - new Date(job.startedAt).getTime()) : '—'}
                </span>
                <span role="cell" className="shrink-0 text-xs"><CostCell jobId={job.id} /></span>
                <span role="cell" className="shrink-0" onClick={(event) => event.stopPropagation()}>{primary}</span>
                <span role="cell" className="shrink-0" onClick={(event) => event.stopPropagation()}>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${title}`} onKeyDown={(event) => event.stopPropagation()}>
                                <EllipsisIcon />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem onSelect={open}><ExternalLinkIcon />Open job</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => openAssistant({ prompt: jobQuestion(job) })}><SparklesIcon />Ask assistant</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onTogglePin(job)}><PinIcon />{pinned ? 'Unpin' : 'Pin'} this job</DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(`${window.location.origin}/jobs/${job.id}`).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'))}><LinkIcon />Copy link</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </span>
            </div>
        </div>
    );
}

/**
 * The jobs table: one line per job on desktop, two stacked lines on a phone. The header is for the wide layout only;
 * every cell is reachable from the keyboard and the row opens on Enter.
 */
export function JobsTable({ rows, tree, density, collapsed, onToggleCollapse, childCounts, watchedIds, pinnedIds, onTogglePin, selected, allSelected, someSelected, onToggle, onToggleAll }: {
    rows: JobTreeRow<JobRow>[];
    tree: boolean;
    density: JobDensity;
    collapsed: Set<string>;
    onToggleCollapse: (id: string) => void;
    childCounts: Map<string, number>;
    watchedIds: Set<string>;
    pinnedIds: Set<string>;
    onTogglePin: (job: JobRow) => void;
    selected: string[];
    allSelected: boolean;
    someSelected: boolean;
    onToggle: (id: string) => void;
    onToggleAll: () => void;
}) {
    return (
        <div role="table" aria-label="Jobs" className="overflow-hidden rounded-lg border">
            <div role="row" className={cn('hidden items-center gap-x-3 border-b bg-muted/40 px-3 py-1.5 text-xs font-medium text-muted-foreground sm:grid', GRID)}>
                <span role="columnheader" className="flex items-center">
                    <Checkbox checked={allSelected ? true : someSelected ? 'indeterminate' : false} onCheckedChange={onToggleAll} aria-label="Select all shown jobs" />
                </span>
                <span role="columnheader">Job</span>
                <span role="columnheader">State</span>
                <span role="columnheader">Repository</span>
                <span role="columnheader">Duration</span>
                <span role="columnheader">Cost</span>
                <span role="columnheader">Next</span>
                <span role="columnheader"><span className="sr-only">Actions</span></span>
            </div>
            <div role="rowgroup">
                {rows.map((row) => (
                    <JobRowItem
                        key={row.job.id}
                        row={row}
                        tree={tree}
                        density={density}
                        collapsed={collapsed.has(row.job.id)}
                        onToggleCollapse={onToggleCollapse}
                        childCount={tree ? row.childCount : (childCounts.get(row.job.id) ?? 0)}
                        watched={watchedIds.has(row.job.id)}
                        pinned={pinnedIds.has(row.job.id)}
                        onTogglePin={onTogglePin}
                        selected={selected.includes(row.job.id)}
                        onToggle={onToggle}
                    />
                ))}
            </div>
        </div>
    );
}
