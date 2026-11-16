import type { DragEvent } from 'react';
import { Link } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ExternalLinkIcon, GitForkIcon, PauseIcon, PlayIcon, RotateCcwIcon, SquareIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { PRIORITY_LANES, priorityLane, type BoardDensity, type PriorityLaneId } from '@/lib/board';
import { FAILURE_LABEL, ROLE_LABEL, TERMINAL_STATES, relativeTime, stateMeta } from '@/lib/format';
import { retryable } from '@/lib/job-list';
import { cn } from '@/lib/utils';

export type BoardJobRow = InferContractRouterOutputs<AppContract>['agentJobs']['list']['jobs'][number];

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
    const provider = [job.agentProvider, job.agentModel].filter(Boolean).join('/');
    const lane = priorityLane(job.priority);
    const compact = density === 'compact';
    const title = job.issueTitle?.trim() || `${job.targetType === 'pull_request' ? 'Pull request' : 'Issue'} ${job.sourceRef}`;

    return (
        <article
            draggable
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            aria-label={`${title} · ${meta.label}`}
            className={cn(
                'group cursor-grab rounded-md border bg-card shadow-xs transition-colors hover:border-foreground/25 active:cursor-grabbing',
                compact ? 'px-2 py-1.5' : 'px-2.5 py-2',
                dragging && 'opacity-40',
            )}
        >
            <div className="flex items-start justify-between gap-1.5">
                <Link
                    to="/jobs/$jobId"
                    params={{ jobId: job.id }}
                    draggable={false}
                    className={cn('min-w-0 font-medium hover:underline', compact ? 'text-xs leading-snug' : 'text-sm leading-snug')}
                    title={title}
                >
                    {title}
                </Link>
                <Button asChild size="icon-xs" variant="ghost" className="shrink-0 opacity-60 group-hover:opacity-100">
                    <Link to="/jobs/$jobId" params={{ jobId: job.id }} aria-label={`Open ${title}`}><ExternalLinkIcon /></Link>
                </Button>
            </div>

            <p className="mt-0.5 truncate text-xs text-muted-foreground" title={job.sourceRef}>
                {job.sourceRef}
                {provider ? ` · ${provider}` : ''}
            </p>

            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                <Badge variant="secondary" className="font-normal">{ROLE_LABEL[job.role] ?? job.role}</Badge>
                {childCount ? (
                    <Badge variant="outline" className="gap-1 font-normal" title={`${childCount} sub-agent${childCount === 1 ? '' : 's'} started`}>
                        <GitForkIcon />{childCount}
                    </Badge>
                ) : null}
                <span className="ml-auto text-xs text-muted-foreground tabular-nums" title={job.createdAt}>{relativeTime(job.createdAt)}</span>
            </div>

            {job.failureKind ? (
                <p className={cn('mt-1 truncate text-xs', meta.tone === 'err' ? 'text-destructive' : 'text-muted-foreground')} title={job.failureMessage ?? job.failureKind}>
                    {FAILURE_LABEL[job.failureKind] ?? job.failureKind}
                </p>
            ) : null}

            <div className="mt-1.5 flex items-center gap-0.5">
                {retryable(job) ? (
                    <Button size="icon-xs" variant="ghost" disabled={!canWrite || busy} aria-label={`Retry ${title}`} title="Retry this job" onClick={onRetry}>
                        <RotateCcwIcon />
                    </Button>
                ) : (
                    <Button size="icon-xs" variant="ghost" disabled={!canWrite || busy} aria-label={`Cancel ${title}`} title="Cancel this job" className="text-destructive hover:text-destructive" onClick={onCancel}>
                        <SquareIcon />
                    </Button>
                )}
                {canPause && !finished ? (
                    job.paused ? (
                        <Button size="icon-xs" variant="ghost" disabled={!canWrite || busy} aria-label={`Resume ${title}`} title="Resume this job" onClick={onResume}><PlayIcon /></Button>
                    ) : (
                        <Button size="icon-xs" variant="ghost" disabled={!canWrite || busy} aria-label={`Pause ${title}`} title="Pause between tool calls" onClick={onPause}><PauseIcon /></Button>
                    )
                ) : null}
                {job.state === 'QUEUED' ? (
                    // The drag between priority lanes, for anyone not using a pointer.
                    <div role="group" aria-label={`Priority for ${title}`} className="ml-auto flex items-center gap-0.5">
                        {PRIORITY_LANES.map((entry) => (
                            <Button
                                key={entry.id}
                                size="xs"
                                variant={lane === entry.id ? 'secondary' : 'ghost'}
                                disabled={!canWrite || busy || lane === entry.id}
                                aria-pressed={lane === entry.id}
                                title={`Move to ${entry.label} priority`}
                                onClick={() => onPriority(entry.id)}
                            >
                                {compact ? entry.label[0] : entry.label}
                            </Button>
                        ))}
                    </div>
                ) : null}
            </div>
        </article>
    );
}
