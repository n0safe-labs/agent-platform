import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDownIcon, ArrowUpIcon, ClockIcon, InboxIcon, PauseIcon, PinIcon, PlayIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { EmptyState, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { duration, TERMINAL_STATES } from '@/lib/format';
import { buildQueue, medianDurationMs } from '@/lib/job-queue';
import { readRetrySchedules } from '@/lib/job-retry';
import { cn } from '@/lib/utils';

const PRIORITIES = [
    { value: 10, label: 'Urgent' },
    { value: 5, label: 'High' },
    { value: 0, label: 'Normal' },
    { value: -5, label: 'Low' },
];

/**
 * The queue console: every queued job in the order the scheduler will claim it, why it is still waiting, a coarse wait
 * estimate, and the three controls a person needs there — hold, resume and priority.
 */
export function QueueConsole() {
    const queryClient = useQueryClient();
    const { canWrite } = useAuth();
    const [schedules, setSchedules] = useState<Record<string, string>>({});
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const sync = () => setSchedules(Object.fromEntries(readRetrySchedules().map((entry) => [entry.jobId, entry.at] as const)));
        sync();
        const clock = window.setInterval(() => {
            sync();
            setNow(Date.now());
        }, 30_000);
        return () => window.clearInterval(clock);
    }, []);

    const queued = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { state: 'QUEUED', limit: 100, sortBy: 'createdAt', sortOrder: 'asc' } }),
        refetchInterval: 15_000,
    });
    const recent = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), refetchInterval: 60_000 });
    const refresh = () => void invalidateRouters(queryClient, 'agentJobs');
    const pause = useMutation(orpc.agentJobs.pause.mutationOptions({ onSuccess: () => { toast.success('Held'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const resume = useMutation(orpc.agentJobs.resume.mutationOptions({ onSuccess: () => { toast.success('Resumed'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const priority = useMutation(orpc.agentJobs.setPriority.mutationOptions({ onSuccess: (_data, variables) => { toast.success(`Priority ${variables.priority}`); refresh(); }, onError: (error) => toast.error(error.message) }));

    const rows = queued.data?.jobs ?? [];
    const activeCount = queued.data?.queue?.activeCount ?? (recent.data?.jobs ?? []).filter((job) => !TERMINAL_STATES.includes(job.state) && job.state !== 'QUEUED').length;
    const median = queued.data?.queue?.observedMedianDurationMs ?? medianDurationMs(recent.data?.jobs ?? []);
    const entries = useMemo(() => buildQueue(rows, { now, activeCount, medianDurationMs: median, scheduledRetries: schedules }), [rows, now, activeCount, median, schedules]);
    const serverQueue = queued.data?.queue;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ClockIcon className="size-4" aria-hidden="true" />Queue console</CardTitle>
                <CardDescription>
                    {queued.isLoading
                        ? 'Loading the queue…'
                        : entries.length
                          ? `${entries.length} queued · ${activeCount} running · ${serverQueue ? 'positions and wait estimated by the server' : 'positions and wait estimated here'} from observed runs`
                          : 'Nothing is waiting for a slot.'}
                </CardDescription>
            </CardHeader>
            <CardContent>
                {queued.isError ? (
                    <p className="text-sm text-destructive">Could not load the queue: {queued.error.message}</p>
                ) : !entries.length ? (
                    <EmptyState icon={<InboxIcon />} title="The queue is empty">Work the bot cannot start yet shows up here, in claim order.</EmptyState>
                ) : (
                    <ol className="grid gap-1.5" aria-label="Queued jobs in claim order">
                        {entries.map((entry) => {
                            const job = entry.job;
                            const current = job.priority ?? 0;
                            const scheduled = schedules[job.id];
                            return (
                                <li key={job.id} className="grid items-center gap-2 rounded-md border bg-card px-2.5 py-2 sm:grid-cols-[2.25rem_minmax(0,1fr)_auto]" >
                                    <span className={cn('grid size-7 place-items-center rounded-full text-xs font-semibold tabular-nums', entry.position === 1 ? 'bg-info/15 text-info' : 'bg-muted text-muted-foreground')} aria-label={`Estimated position ${entry.position}`} title={`Estimated position ${entry.position} in the claim order`}>
                                        {entry.position}
                                    </span>
                                    <div className="min-w-0">
                                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                            <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline">
                                                {job.issueTitle ?? job.sourceRef}
                                            </Link>
                                            {current ? <Badge variant="outline" className="font-normal tabular-nums">{current > 0 ? `+${current}` : current} priority</Badge> : null}
                                            {job.paused ? <Badge variant="outline" className="border-warning/40 font-normal text-warning">Held</Badge> : null}
                                            {entry.blockers.filter((blocker) => blocker.code !== 'paused').map((blocker) => (
                                                <Badge key={`${blocker.code}-${blocker.label}`} variant="secondary" className="font-normal">{blocker.label}</Badge>
                                            ))}
                                            {!job.paused && entry.blockers.length === 0 ? <Badge variant="outline" className="border-success/40 font-normal text-success">Ready</Badge> : null}
                                            {scheduled ? <Badge variant="outline" className="gap-1 font-normal"><PinIcon className="size-3" />Retry scheduled</Badge> : null}
                                        </div>
                                        <p className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground" title={job.sourceRef}>
                                            <span className="truncate">{job.sourceRef} · {job.repositoryFullName}</span>
                                            <span className="inline-flex items-center gap-1">
                                                Estimated position {entry.position}
                                                <DataSourceBadge source="estimated" detail="The scheduler's claim order; the queue changes between reads, so this is not a promise." />
                                            </span>
                                            <span className="inline-flex items-center gap-1">
                                                {entry.estimatedWaitMs !== null ? `Estimated wait ${duration(entry.estimatedWaitMs)}` : 'Estimated wait unknown'}
                                                <DataSourceBadge
                                                    source={entry.estimatedWaitMs !== null ? 'estimated' : 'unreported'}
                                                    detail={entry.source === 'server' ? 'Computed by the server from the queue and the observed median run time; not a promise.' : 'Computed in this browser from the queue and observed runs until the server sends its own estimate.'}
                                                />
                                            </span>
                                            {entry.estimatedStartAt ? <span>· estimated start ~{new Date(entry.estimatedStartAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span> : ''}
                                            {job.nextAttemptAt && Date.parse(job.nextAttemptAt) > now ? <span>· server retry {new Date(job.nextAttemptAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span> : ''}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-1 justify-self-end">
                                        {job.paused ? (
                                            <Button size="xs" variant="outline" disabled={!canWrite || resume.isPending} onClick={() => resume.mutate({ jobId: job.id })}><PlayIcon />Resume</Button>
                                        ) : (
                                            <Button size="xs" variant="outline" disabled={!canWrite || pause.isPending} onClick={() => pause.mutate({ jobId: job.id })}><PauseIcon />Hold</Button>
                                        )}
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <Button size="xs" variant="ghost" disabled={!canWrite} aria-label={`Change priority of ${job.issueTitle ?? job.sourceRef}`}>
                                                    {current >= 0 ? <ArrowUpIcon /> : <ArrowDownIcon />}Priority
                                                </Button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end">
                                                <DropdownMenuLabel>Claim this job</DropdownMenuLabel>
                                                {PRIORITIES.map((option) => (
                                                    <DropdownMenuItem key={option.value} disabled={option.value === current} onSelect={() => priority.mutate({ jobId: job.id, priority: option.value })}>
                                                        {option.label} ({option.value})
                                                    </DropdownMenuItem>
                                                ))}
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    </div>
                                </li>
                            );
                        })}
                    </ol>
                )}
            </CardContent>
        </Card>
    );
}
