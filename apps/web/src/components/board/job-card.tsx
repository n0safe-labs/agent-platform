import type { DragEvent } from 'react';
import { Link } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import {
    BugIcon,
    CircleIcon,
    ExternalLinkIcon,
    FlaskConicalIcon,
    GitForkIcon,
    GitPullRequestIcon,
    GripVerticalIcon,
    ListOrderedIcon,
    MoreHorizontalIcon,
    PauseIcon,
    PlayIcon,
    RotateCcwIcon,
    SearchIcon,
    SquareIcon,
    WrenchIcon,
    type LucideIcon,
} from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { StatusBadge } from '@/components/app/kit';
import { PRIORITY_LANES, priorityLane, type BoardDensity, type PriorityLaneId } from '@/lib/board';
import { FAILURE_LABEL, ROLE_LABEL, TERMINAL_STATES, relativeTime, stateMeta } from '@/lib/format';
import { retryable } from '@/lib/job-list';
import { cn } from '@/lib/utils';

export type BoardJobRow = InferContractRouterOutputs<AppContract>['agentJobs']['list']['jobs'][number];

const ROLE_ICON: Record<string, LucideIcon> = {
    issue_solver: WrenchIcon,
    code_reviewer: GitPullRequestIcon,
    issue_triage: SearchIcon,
    qa_tester: FlaskConicalIcon,
    investigator: BugIcon,
};

/** One card: what the job is, where it is, how it is doing, and the actions that need no drag. */
export function BoardJobCard({ job, density, childCount, canWrite, canPause, dragging, busy, onPriority, onRetry, onCancel, onPause, onResume, onDragStart, onDragEnd }: {
    job: BoardJobRow;
    density: BoardDensity;
    childCount: number;
    canWrite: boolean;
    canPause: boolean;
    dragging: boolean;
    busy: boolean;
    onPriority: (lane: PriorityLaneId) => void;
    onRetry: () => void;
    onCancel: () => void;
    onPause: () => void;
    onResume: () => void;
    onDragStart: (event: DragEvent<HTMLElement>) => void;
    onDragEnd: () => void;
}) {
    const meta = stateMeta(job);
    const finished = TERMINAL_STATES.includes(job.state);
    const provider = [job.agentProvider, job.agentModel].filter(Boolean).join(' / ');
    const lane = priorityLane(job.priority);
    const compact = density === 'compact';
    const title = job.issueTitle?.trim() || `${job.targetType === 'pull_request' ? 'Pull request' : 'Issue'} ${job.sourceRef}`;
    const role = ROLE_LABEL[job.role] ?? job.role;
    const RoleIcon = ROLE_ICON[job.role] ?? CircleIcon;
    const priority = PRIORITY_LANES.find((entry) => entry.id === lane);
    const queued = job.state === 'QUEUED';

    return (
        <article
            aria-label={`${title} · ${meta.label}`}
            data-dragging={dragging || undefined}
            className={cn(
                'group relative rounded-lg border bg-card shadow-xs transition-[box-shadow,transform,border-color,opacity] duration-150 hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-md',
                compact ? 'p-2' : 'p-2.5',
                dragging && 'opacity-40 ring-2 ring-primary/40',
            )}
        >
            <div className="flex items-start gap-1">
                <button
                    type="button"
                    draggable
                    onDragStart={onDragStart}
                    onDragEnd={onDragEnd}
                    aria-label={`Drag ${title} to change its priority or drop it on an action`}
                    title="Drag to reprioritize or drop on an action"
                    className="-ml-1 mt-0.5 grid size-5 shrink-0 cursor-grab place-items-center rounded text-muted-foreground opacity-50 hover:bg-muted hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:cursor-grabbing"
                >
                    <GripVerticalIcon className="size-3.5" aria-hidden="true" />
                </button>
                <Link
                    to="/jobs/$jobId"
                    params={{ jobId: job.id }}
                    draggable={false}
                    className={cn('min-w-0 flex-1 font-medium break-words hover:underline', compact ? 'text-xs leading-snug' : 'text-sm leading-snug', 'line-clamp-2')}
                    title={title}
                >
                    {title}
                </Link>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button size="icon-xs" variant="ghost" className="shrink-0 opacity-60 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Actions for ${title}`}>
                            <MoreHorizontalIcon />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">
                        <DropdownMenuItem asChild>
                            <Link to="/jobs/$jobId" params={{ jobId: job.id }}><ExternalLinkIcon />Open job</Link>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {retryable(job) ? (
                            <DropdownMenuItem onSelect={onRetry} disabled={!canWrite || busy}><RotateCcwIcon />Retry this job</DropdownMenuItem>
                        ) : (
                            <DropdownMenuItem onSelect={onCancel} disabled={!canWrite || busy} variant="destructive"><SquareIcon />Cancel this job</DropdownMenuItem>
                        )}
                        {canPause && !finished ? (
                            job.paused ? (
                                <DropdownMenuItem onSelect={onResume} disabled={!canWrite || busy}><PlayIcon />Resume this job</DropdownMenuItem>
                            ) : (
                                <DropdownMenuItem onSelect={onPause} disabled={!canWrite || busy}><PauseIcon />Pause between tool calls</DropdownMenuItem>
                            )
                        ) : null}
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Scheduling priority{queued ? '' : ' (applies when queued)'}</DropdownMenuLabel>
                        {PRIORITY_LANES.map((entry) => (
                            <DropdownMenuItem key={entry.id} onSelect={() => onPriority(entry.id)} disabled={!canWrite || busy || !queued || lane === entry.id}>
                                <ListOrderedIcon />{entry.label}{lane === entry.id ? ' (current)' : ''}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            <Link to="/jobs/$jobId" params={{ jobId: job.id }} draggable={false} className="mt-1 block truncate text-xs text-muted-foreground hover:text-foreground" title={job.sourceRef}>
                {job.sourceRef}{provider ? ` · ${provider}` : ''}
            </Link>

            <div className="mt-2 flex flex-wrap items-center gap-1">
                <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                {lane !== 'normal' ? (
                    <Badge variant="outline" className="gap-1 border-primary/30 bg-primary/10 font-medium text-primary">
                        <ListOrderedIcon />{priority?.label}
                    </Badge>
                ) : null}
                <Badge variant="secondary" className="gap-1 font-normal" title={role}>
                    <RoleIcon aria-hidden="true" /><span className="max-w-28 truncate">{role}</span>
                </Badge>
                {childCount ? (
                    <Badge variant="outline" className="gap-1 font-normal" title={`${childCount} sub-agent${childCount === 1 ? '' : 's'} started`}>
                        <GitForkIcon aria-hidden="true" />{childCount}
                    </Badge>
                ) : null}
                <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums" title={job.createdAt}>{relativeTime(job.createdAt)}</span>
            </div>

            {job.failureKind ? (
                <p className={cn('mt-1.5 line-clamp-2 text-xs', meta.tone === 'err' ? 'text-destructive' : 'text-muted-foreground')} title={job.failureMessage ?? job.failureKind}>
                    {FAILURE_LABEL[job.failureKind] ?? job.failureKind}
                    {job.failureMessage ? ` · ${job.failureMessage}` : ''}
                </p>
            ) : null}
        </article>
    );
}
