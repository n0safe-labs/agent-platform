import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { InboxIcon, RotateCcwIcon, SearchIcon, SquareIcon, XIcon } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@n0safe-labs/ui/components/shadcn/alert-dialog';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { EmptyState, Notice, PageHeader, SelectField, toast } from '@/components/app/kit';
import { BoardColumnCell, BoardColumnHeader } from '@/components/board/column';
import { BoardDropZone } from '@/components/board/drop-zone';
import { BoardJobCard, type BoardJobRow } from '@/components/board/job-card';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
    BOARD_COLUMNS,
    DEFAULT_BOARD_PREFS,
    PRIORITY_LANES,
    filterJobs,
    groupByColumn,
    groupByPriority,
    priorityChange,
    readBoardPrefs,
    swimlanes,
    writeBoardPrefs,
    type BoardColumnId,
    type BoardPrefs,
    type PriorityLaneId,
} from '@/lib/board';
import { ROLE_LABEL, STATE_META } from '@/lib/format';
import { cancellable, retryable } from '@/lib/job-list';
import { cn } from '@/lib/utils';

export const Route = createFileRoute('/board')({
    head: () => ({ meta: [{ title: 'Board · Agent Platform' }] }),
    component: BoardPage,
});

const STATE_OPTIONS = BOARD_COLUMNS.flatMap((column) => column.states).map((value) => ({ value, label: STATE_META[value]?.label ?? value }));
const ROLE_OPTIONS = Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }));
/** One page of jobs: enough to see projects move, without paging a board. */
const LIMIT = 100;

function BoardPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { canWrite, isMember } = useAuth();
    const ready = mounted && isMember;
    const queryClient = useQueryClient();

    const [prefs, setPrefs] = useState<BoardPrefs>(DEFAULT_BOARD_PREFS);
    useEffect(() => setPrefs(readBoardPrefs()), []);
    const [collapsed, setCollapsed] = useState<BoardColumnId[]>([]);
    const [draggedId, setDraggedId] = useState('');
    const [pending, setPending] = useState<{ kind: 'retry' | 'cancel'; job: BoardJobRow } | null>(null);

    const jobsQuery = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: LIMIT } }), enabled: ready, refetchInterval: 20_000 });
    const capabilities = useQuery({ ...orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }), enabled: ready, staleTime: 60_000, retry: false });
    const canPause = capabilities.data?.pause !== false;

    const refresh = () => invalidateRouters(queryClient, 'agentJobs');
    const priority = useMutation(
        orpc.agentJobs.setPriority.mutationOptions({
            onSuccess: (_data, variables) => {
                toast.success(`Priority set to ${PRIORITY_LANES.find((lane) => lane.priority === variables.priority)?.label ?? variables.priority}`);
                void refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const cancel = useMutation(
        orpc.agentJobs.cancel.mutationOptions({
            onSuccess: () => { toast.success('Cancelling…'); setPending(null); void refresh(); },
            onError: (error) => { toast.error(error.message); setPending(null); },
        }),
    );
    const retry = useMutation(
        orpc.agentJobs.retry.mutationOptions({
            onSuccess: () => { toast.success('Retry queued'); setPending(null); void refresh(); },
            onError: (error) => { toast.error(error.message); setPending(null); },
        }),
    );
    const pause = useMutation(orpc.agentJobs.pause.mutationOptions({ onSuccess: () => { toast.success('Paused'); void refresh(); }, onError: (error) => toast.error(error.message) }));
    const resume = useMutation(orpc.agentJobs.resume.mutationOptions({ onSuccess: () => { toast.success('Resumed'); void refresh(); }, onError: (error) => toast.error(error.message) }));

    const allRows = useMemo(() => jobsQuery.data?.jobs ?? [], [jobsQuery.data]);
    const visible = useMemo(() => filterJobs(allRows, prefs), [allRows, prefs]);
    const lanes = useMemo(() => swimlanes(visible), [visible]);
    const projectOptions = useMemo(() => swimlanes(allRows).map((lane) => ({ value: lane.id, label: lane.id })), [allRows]);
    const byColumn = useMemo(() => groupByColumn(visible), [visible]);
    const counts = useMemo(() => Object.fromEntries(BOARD_COLUMNS.map((column) => [column.id, byColumn[column.id].length])) as Record<BoardColumnId, number>, [byColumn]);
    const childCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const row of allRows) if (row.parentJobId) counts.set(row.parentJobId, (counts.get(row.parentJobId) ?? 0) + 1);
        return counts;
    }, [allRows]);
    const byId = useMemo(() => new Map(allRows.map((job) => [job.id, job] as const)), [allRows]);
    const dragged = draggedId ? (byId.get(draggedId) ?? null) : null;
    const total = jobsQuery.data?.total ?? 0;

    const updatePrefs = (patch: Partial<BoardPrefs>) => {
        setPrefs((previous) => {
            const next = { ...previous, ...patch };
            writeBoardPrefs(next);
            return next;
        });
    };
    const toggleColumn = (id: BoardColumnId) => setCollapsed((previous) => (previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous, id]));

    const droppedJob = (event: DragEvent<HTMLDivElement>): BoardJobRow | undefined => byId.get(draggedId || event.dataTransfer.getData('text/plain'));

    const dropPriority = (lane: PriorityLaneId) => (event: DragEvent<HTMLDivElement>) => {
        const job = droppedJob(event);
        setDraggedId('');
        if (!job) return;
        const next = priorityChange(job, lane);
        if (next === null) {
            if (job.state !== 'QUEUED') toast.error('Only a queued job can be reordered');
            return;
        }
        priority.mutate({ jobId: job.id, priority: next });
    };

    const dropAction = (kind: 'retry' | 'cancel') => (event: DragEvent<HTMLDivElement>) => {
        const job = droppedJob(event);
        setDraggedId('');
        if (!job) return;
        if (kind === 'retry' && !retryable(job)) return void toast.error('Only a finished job can be retried');
        if (kind === 'cancel' && !cancellable(job)) return void toast.error('That job has already finished');
        setPending({ kind, job });
    };

    const card = (job: BoardJobRow) => (
        <BoardJobCard
            key={job.id}
            job={job}
            density={prefs.density}
            childCount={childCounts.get(job.id) ?? 0}
            canWrite={canWrite}
            canPause={canPause}
            dragging={draggedId === job.id}
            busy={[priority, cancel, retry, pause, resume].some((mutation) => mutation.isPending && mutation.variables?.jobId === job.id)}
            onPriority={(lane) => {
                const next = priorityChange(job, lane);
                if (next !== null) priority.mutate({ jobId: job.id, priority: next });
            }}
            onRetry={() => setPending({ kind: 'retry', job })}
            onCancel={() => setPending({ kind: 'cancel', job })}
            onPause={() => pause.mutate({ jobId: job.id })}
            onResume={() => resume.mutate({ jobId: job.id })}
            onDragStart={(event) => {
                event.dataTransfer.setData('text/plain', job.id);
                event.dataTransfer.effectAllowed = 'move';
                setDraggedId(job.id);
            }}
            onDragEnd={() => setDraggedId('')}
        />
    );

    const filtered = Boolean(prefs.project || prefs.query.trim() || prefs.role || prefs.state);
    const columnWidth = (id: BoardColumnId) => (collapsed.includes(id) ? '2.75rem' : prefs.density === 'compact' ? '13rem' : '16rem');
    const gridStyle = { gridTemplateColumns: `10rem ${BOARD_COLUMNS.map((column) => columnWidth(column.id)).join(' ')}` };

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Board"
                description={
                    total > allRows.length
                        ? `${total} jobs in total; the newest ${allRows.length} are on the board. Drag a queued card between priority lanes, or a card onto Retry/Cancel.`
                        : 'Every job by lifecycle and project. Drag a queued card between priority lanes, or a card onto Retry/Cancel.'
                }
                actions={
                    <Button variant="outline" asChild>
                        <Link to="/">List view</Link>
                    </Button>
                }
            />

            <div className="flex flex-wrap items-end gap-2">
                <div className="relative">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input
                        value={prefs.query}
                        onChange={(event) => updatePrefs({ query: event.target.value })}
                        placeholder="Search jobs…"
                        aria-label="Search jobs"
                        className="h-8 w-56 pr-7 pl-7 text-sm"
                    />
                    {prefs.query ? (
                        <button type="button" className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-muted" aria-label="Clear the search" onClick={() => updatePrefs({ query: '' })}>
                            <XIcon className="size-3.5" />
                        </button>
                    ) : null}
                </div>
                <SelectField small className="w-52" value={prefs.project} options={projectOptions} clearLabel="All projects" onChange={(value) => updatePrefs({ project: String(value) })} />
                <SelectField small className="w-40" value={prefs.state} options={STATE_OPTIONS} clearLabel="All states" onChange={(value) => updatePrefs({ state: String(value) })} />
                <SelectField small className="w-40" value={prefs.role} options={ROLE_OPTIONS} clearLabel="All roles" onChange={(value) => updatePrefs({ role: String(value) })} />
                <ToggleGroup
                    type="single"
                    variant="outline"
                    size="sm"
                    value={prefs.density}
                    onValueChange={(value) => {
                        if (value === 'compact' || value === 'comfortable') updatePrefs({ density: value });
                    }}
                    aria-label="Card density"
                >
                    <ToggleGroupItem value="compact">Compact</ToggleGroupItem>
                    <ToggleGroupItem value="comfortable">Comfortable</ToggleGroupItem>
                </ToggleGroup>
                {filtered ? (
                    <Button size="sm" variant="ghost" onClick={() => updatePrefs({ project: '', query: '', role: '', state: '' })}>Clear filters</Button>
                ) : null}
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
                <BoardDropZone
                    label="Drop to retry"
                    hint="Finished jobs start a new attempt, after you confirm."
                    armed={Boolean(dragged && canWrite && retryable(dragged))}
                    onDrop={dropAction('retry')}
                    className={cn('min-h-16', !canWrite && 'opacity-50')}
                >
                    <div className="flex justify-end px-2 pb-1.5"><RotateCcwIcon className="size-4 text-muted-foreground" aria-hidden="true" /></div>
                </BoardDropZone>
                <BoardDropZone
                    label="Drop to cancel"
                    hint="Stops a job that has not finished, after you confirm."
                    armed={Boolean(dragged && canWrite && cancellable(dragged))}
                    onDrop={dropAction('cancel')}
                    className={cn('min-h-16', !canWrite && 'opacity-50')}
                >
                    <div className="flex justify-end px-2 pb-1.5"><SquareIcon className="size-4 text-muted-foreground" aria-hidden="true" /></div>
                </BoardDropZone>
            </div>

            {jobsQuery.isError ? (
                <Notice tone="err" title="Could not load jobs">
                    {jobsQuery.error.message} <Button size="xs" variant="outline" onClick={() => void jobsQuery.refetch()}>Retry</Button>
                </Notice>
            ) : !mounted || jobsQuery.isLoading ? (
                <div className="grid gap-2"><Skeleton className="h-10" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div>
            ) : !allRows.length ? (
                <EmptyState icon={<InboxIcon />} title={filtered ? 'No jobs match these filters' : 'No jobs yet'}>
                    {filtered ? 'Try clearing a filter.' : 'Jobs from your platforms show up here once the bot picks them up.'}
                </EmptyState>
            ) : !visible.length ? (
                <EmptyState icon={<SearchIcon />} title="No jobs match these filters" action={<Button size="sm" variant="outline" onClick={() => updatePrefs({ project: '', query: '', role: '', state: '' })}>Clear filters</Button>}>
                    Try another project, role or state.
                </EmptyState>
            ) : (
                <div className="overflow-x-auto pb-2">
                    <div className="grid min-w-full gap-1.5" style={gridStyle}>
                        <div className="sticky left-0 z-20 bg-background" aria-hidden="true" />
                        {BOARD_COLUMNS.map((column) => (
                            <BoardColumnHeader key={column.id} column={column} count={counts[column.id]} collapsed={collapsed.includes(column.id)} onToggle={() => toggleColumn(column.id)} />
                        ))}

                        {lanes.map((lane) => (
                            <div key={lane.id} className="contents">
                                <div className="sticky left-0 z-10 flex flex-col justify-center gap-0.5 rounded-lg bg-background py-2 pr-2">
                                    <p className="truncate text-sm font-medium" title={lane.label}>{lane.label}</p>
                                    <p className="text-xs text-muted-foreground">{lane.jobs.length} job{lane.jobs.length === 1 ? '' : 's'}</p>
                                </div>
                                {BOARD_COLUMNS.map((column) => (
                                    <BoardColumnCell key={column.id} column={column} density={prefs.density} collapsed={collapsed.includes(column.id)}>
                                        {column.id === 'backlog' ? (
                                            <BacklogLanes jobs={groupByPriority(byColumn.backlog)} armed={Boolean(dragged && canWrite)} onDrop={dropPriority} card={card} />
                                        ) : byColumn[column.id].length ? (
                                            byColumn[column.id].map(card)
                                        ) : (
                                            <p className="px-1 py-3 text-center text-xs text-muted-foreground">—</p>
                                        )}
                                    </BoardColumnCell>
                                ))}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <AlertDialog open={Boolean(pending)} onOpenChange={(open) => { if (!open) setPending(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{pending?.kind === 'retry' ? 'Retry this job?' : 'Cancel this job?'}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {pending?.kind === 'retry'
                                ? `“${pending.job.issueTitle ?? pending.job.sourceRef}” starts a new attempt from the same task.`
                                : `“${pending?.job.issueTitle ?? pending?.job.sourceRef ?? 'This job'}” stops where it is; work it did not publish is lost.`}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Keep it</AlertDialogCancel>
                        <AlertDialogAction
                            variant={pending?.kind === 'cancel' ? 'destructive' : 'default'}
                            disabled={!canWrite}
                            onClick={() => {
                                if (!pending) return;
                                if (pending.kind === 'retry') retry.mutate({ jobId: pending.job.id });
                                else cancel.mutate({ jobId: pending.job.id });
                            }}
                        >
                            {pending?.kind === 'retry' ? 'Retry' : 'Cancel the job'}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}

/** Backlog keeps its three priority lanes so a drop has somewhere to land; the card buttons do the same from the keyboard. */
function BacklogLanes({ jobs, armed, onDrop, card }: {
    jobs: Record<PriorityLaneId, BoardJobRow[]>;
    armed: boolean;
    onDrop: (lane: PriorityLaneId) => (event: DragEvent<HTMLDivElement>) => void;
    card: (job: BoardJobRow) => ReactNode;
}) {
    const total = jobs.high.length + jobs.normal.length + jobs.low.length;
    if (!armed && !total) return <p className="px-1 py-3 text-center text-xs text-muted-foreground">—</p>;
    return (
        <>
            {PRIORITY_LANES.map((lane) => (
                <BoardDropZone
                    key={lane.id}
                    label={`${lane.label} · ${jobs[lane.id].length}`}
                    armed={armed}
                    onDrop={onDrop(lane.id)}
                    className="min-h-10 bg-background/50"
                >
                    <div className="grid gap-1 p-1">
                        {jobs[lane.id].length ? jobs[lane.id].map(card) : <p className="rounded border border-dashed px-1 py-1.5 text-center text-xs text-muted-foreground">Drop here</p>}
                    </div>
                </BoardDropZone>
            ))}
        </>
    );
}
