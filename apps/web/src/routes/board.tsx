import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import { BookmarkIcon, ChevronDownIcon, InboxIcon, RefreshCwIcon, RotateCcwIcon, SaveIcon, SearchIcon, SquareIcon, Trash2Icon, XIcon } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@n0safe-labs/ui/components/shadcn/alert-dialog';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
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
    DEFAULT_WIP_LIMITS,
    PRIORITY_LANES,
    addBoardView,
    describeBoardView,
    filterJobs,
    groupByColumn,
    groupByPriority,
    priorityChange,
    readBoardPrefs,
    readBoardViews,
    removeBoardView,
    swimlanes,
    writeBoardPrefs,
    writeBoardViews,
    type BoardColumnId,
    type BoardPrefs,
    type BoardView,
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

const COLUMN_EMPTY: Record<BoardColumnId, string> = {
    backlog: 'No queued jobs',
    running: 'Nothing running',
    waiting: 'No one is blocked',
    review: 'Nothing to review',
    done: 'No finished jobs',
    failed: 'No failures',
};

function BoardPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { canWrite, isMember } = useAuth();
    const ready = mounted && isMember;
    const queryClient = useQueryClient();

    const [prefs, setPrefs] = useState<BoardPrefs>(DEFAULT_BOARD_PREFS);
    useEffect(() => setPrefs(readBoardPrefs()), []);
    const [views, setViews] = useState<BoardView[]>([]);
    useEffect(() => setViews(readBoardViews()), []);
    const [viewName, setViewName] = useState('');
    const [saveViewOpen, setSaveViewOpen] = useState(false);
    const [collapsed, setCollapsed] = useState<BoardColumnId[]>([]);
    const [collapsedLanes, setCollapsedLanes] = useState<string[]>([]);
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
    const childCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const row of allRows) if (row.parentJobId) counts.set(row.parentJobId, (counts.get(row.parentJobId) ?? 0) + 1);
        return counts;
    }, [allRows]);
    const byId = useMemo(() => new Map(allRows.map((job) => [job.id, job] as const)), [allRows]);
    const dragged = draggedId ? (byId.get(draggedId) ?? null) : null;
    const total = jobsQuery.data?.total ?? 0;
    const showLaneChrome = lanes.length > 1;

    const updatePrefs = (patch: Partial<BoardPrefs>) => {
        setPrefs((previous) => {
            const next = { ...previous, ...patch };
            writeBoardPrefs(next);
            return next;
        });
    };
    const applyView = (view: BoardView) => {
        setPrefs(view.prefs);
        writeBoardPrefs(view.prefs);
    };
    const saveView = () => {
        const next = addBoardView(views, viewName, prefs);
        setViews(next);
        writeBoardViews(next);
        setSaveViewOpen(false);
        setViewName('');
        toast.success('View saved');
    };
    const deleteView = (id: string) => {
        const next = removeBoardView(views, id);
        setViews(next);
        writeBoardViews(next);
    };
    const toggleColumn = (id: BoardColumnId) => setCollapsed((previous) => (previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous, id]));
    const toggleLane = (id: string) => setCollapsedLanes((previous) => (previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous, id]));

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
                // The handle is tiny; drag the whole card as the preview so the target is obvious.
                const article = event.currentTarget.closest('article');
                if (article) {
                    const rect = article.getBoundingClientRect();
                    event.dataTransfer.setDragImage(article, event.clientX - rect.left, event.clientY - rect.top);
                }
                setDraggedId(job.id);
            }}
            onDragEnd={() => setDraggedId('')}
        />
    );

    const columnBody = (columnId: BoardColumnId, grouped: Record<BoardColumnId, BoardJobRow[]>) => {
        if (columnId === 'backlog') {
            return (
                <BacklogLanes
                    jobs={groupByPriority(grouped.backlog)}
                    armed={Boolean(dragged && canWrite)}
                    onDrop={dropPriority}
                    card={card}
                />
            );
        }
        const rows = grouped[columnId];
        if (!rows.length) return <ColumnEmpty label={COLUMN_EMPTY[columnId]} />;
        return <div className={cn('flex flex-col', prefs.density === 'compact' ? 'gap-1.5' : 'gap-2')}>{rows.map(card)}</div>;
    };

    const filtered = Boolean(prefs.project || prefs.query.trim() || prefs.role || prefs.state);

    return (
        <div className="grid gap-5">
            <PageHeader
                title="Board"
                description={
                    total > allRows.length
                        ? `${total} jobs in total; the newest ${allRows.length} are on the board. Drag a card by its handle, or use its menu.`
                        : 'Every job by lifecycle and project. Drag a card by its handle, or use its menu.'
                }
                actions={
                    <Button variant="outline" asChild>
                        <Link to="/">List view</Link>
                    </Button>
                }
            />

            <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Board filters">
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
                <Button size="sm" variant="outline" onClick={() => void jobsQuery.refetch()} disabled={jobsQuery.isFetching} aria-label="Refresh jobs">
                    <RefreshCwIcon className={cn(jobsQuery.isFetching && 'animate-spin')} />
                    <span className="hidden sm:inline">Refresh</span>
                </Button>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="outline" aria-label="Saved board views">
                            <BookmarkIcon />Views{views.length ? ` (${views.length})` : ''}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-64">
                        {views.length ? (
                            views.map((view) => (
                                <DropdownMenuItem key={view.id} onSelect={() => applyView(view)}>
                                    <BookmarkIcon />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate font-medium">{view.name}</span>
                                        <span className="block truncate text-xs text-muted-foreground">{describeBoardView(view)}</span>
                                    </span>
                                </DropdownMenuItem>
                            ))
                        ) : (
                            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">No saved views yet</DropdownMenuLabel>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => { setViewName(prefs.project || 'My view'); setSaveViewOpen(true); }}>
                            <SaveIcon />Save current view…
                        </DropdownMenuItem>
                        {views.length ? (
                            <>
                                <DropdownMenuSeparator />
                                {views.map((view) => (
                                    <DropdownMenuItem key={`delete-${view.id}`} variant="destructive" onSelect={() => deleteView(view.id)}>
                                        <Trash2Icon />Delete “{view.name}”
                                    </DropdownMenuItem>
                                ))}
                            </>
                        ) : null}
                    </DropdownMenuContent>
                </DropdownMenu>
                <span className="ml-auto text-xs text-muted-foreground tabular-nums" title={`${allRows.length} loaded, ${total} in total`}>
                    {filtered ? `${visible.length} shown · ` : ''}{allRows.length}{total > allRows.length ? `/${total}` : ''} jobs
                </span>
                {filtered ? (
                    <Button size="sm" variant="ghost" onClick={() => updatePrefs({ project: '', query: '', role: '', state: '' })}>Clear filters</Button>
                ) : null}
            </div>

            {jobsQuery.isError ? (
                <Notice tone="err" title="Could not load jobs">
                    {jobsQuery.error.message} <Button size="xs" variant="outline" onClick={() => void jobsQuery.refetch()}>Retry</Button>
                </Notice>
            ) : !mounted || jobsQuery.isLoading ? (
                <div className="flex gap-3 overflow-hidden" aria-label="Loading the board">
                    {BOARD_COLUMNS.slice(0, 4).map((column) => (
                        <div key={column.id} className="w-[20rem] shrink-0">
                            <Skeleton className="h-9 rounded-t-lg" />
                            <div className="mt-2 grid gap-2 rounded-b-lg border border-t-0 bg-muted/20 p-2">
                                <Skeleton className="h-24" />
                                <Skeleton className="h-20" />
                            </div>
                        </div>
                    ))}
                </div>
            ) : !allRows.length ? (
                <EmptyState
                    icon={<InboxIcon />}
                    title={filtered ? 'No jobs match these filters' : 'No jobs yet'}
                    action={<Button size="sm" variant="outline" asChild><Link to="/">Open the jobs list</Link></Button>}
                >
                    {filtered ? 'Try clearing a filter.' : 'Jobs from your platforms show up here once the bot picks them up.'}
                </EmptyState>
            ) : !visible.length ? (
                <EmptyState icon={<SearchIcon />} title="No jobs match these filters" action={<Button size="sm" variant="outline" onClick={() => updatePrefs({ project: '', query: '', role: '', state: '' })}>Clear filters</Button>}>
                    Try another project, role or state.
                </EmptyState>
            ) : (
                <div className="max-h-[calc(100dvh-14rem)] min-h-96 snap-x overflow-auto rounded-xl border bg-muted/30">
                    <div className="min-w-max p-3">
                        <div className="sticky top-0 z-20 flex items-start gap-3 bg-muted/30">
                            {BOARD_COLUMNS.map((column) => (
                                <BoardColumnHeader
                                    key={column.id}
                                    column={column}
                                    count={byColumn[column.id].length}
                                    limit={DEFAULT_WIP_LIMITS[column.id]}
                                    density={prefs.density}
                                    collapsed={collapsed.includes(column.id)}
                                    onToggle={() => toggleColumn(column.id)}
                                />
                            ))}
                        </div>

                        {lanes.map((lane) => {
                            const laneCollapsed = showLaneChrome && collapsedLanes.includes(lane.id);
                            const laneByColumn = groupByColumn(lane.jobs);
                            return (
                                <section key={lane.id} className="mt-4 first-of-type:mt-0" aria-label={showLaneChrome ? lane.label : undefined}>
                                    {showLaneChrome ? (
                                        <div className="sticky left-0 z-10 mb-2 inline-flex max-w-full items-center gap-2 rounded-md border bg-background/95 px-2 py-1 shadow-xs backdrop-blur">
                                            <button
                                                type="button"
                                                onClick={() => toggleLane(lane.id)}
                                                aria-expanded={!laneCollapsed}
                                                className="flex items-center gap-1.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                                            >
                                                <ChevronDownIcon className={cn('size-3.5 text-muted-foreground transition-transform', laneCollapsed && '-rotate-90')} aria-hidden="true" />
                                                <span className="truncate text-sm font-semibold">{lane.label}</span>
                                            </button>
                                            <span className="text-xs text-muted-foreground tabular-nums">{lane.jobs.length} job{lane.jobs.length === 1 ? '' : 's'}</span>
                                        </div>
                                    ) : null}
                                    {laneCollapsed ? null : (
                                        <div className="flex items-start gap-3">
                                            {BOARD_COLUMNS.map((column) => (
                                                <BoardColumnCell key={column.id} column={column} density={prefs.density} collapsed={collapsed.includes(column.id)}>
                                                    {columnBody(column.id, laneByColumn)}
                                                </BoardColumnCell>
                                            ))}
                                        </div>
                                    )}
                                </section>
                            );
                        })}
                    </div>
                </div>
            )}

            {dragged ? (
                <div className="fixed inset-x-0 bottom-5 z-40 mx-auto flex w-fit max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-xl border bg-background/95 p-1.5 shadow-xl backdrop-blur">
                    <span className="max-w-56 truncate px-2 text-xs font-medium" title={dragged.issueTitle ?? dragged.sourceRef}>
                        {dragged.issueTitle ?? dragged.sourceRef}
                    </span>
                    <BoardDropZone
                        label="Retry"
                        hint="Finished jobs only"
                        armed={Boolean(canWrite && retryable(dragged))}
                        onDrop={dropAction('retry')}
                        className={cn('min-w-40 border-dashed bg-background px-1', !canWrite && 'opacity-50')}
                    >
                        <div className="flex justify-end px-2 pb-1.5"><RotateCcwIcon className="size-4 text-muted-foreground" aria-hidden="true" /></div>
                    </BoardDropZone>
                    <BoardDropZone
                        label="Cancel"
                        hint="Stops an unfinished job"
                        armed={Boolean(canWrite && cancellable(dragged))}
                        onDrop={dropAction('cancel')}
                        className={cn('min-w-40 border-dashed bg-background px-1', !canWrite && 'opacity-50')}
                    >
                        <div className="flex justify-end px-2 pb-1.5"><SquareIcon className="size-4 text-muted-foreground" aria-hidden="true" /></div>
                    </BoardDropZone>
                    <Button size="icon-xs" variant="ghost" aria-label="Stop dragging" onClick={() => setDraggedId('')}><XIcon /></Button>
                </div>
            ) : null}

            <Dialog open={saveViewOpen} onOpenChange={setSaveViewOpen}>
                <DialogContent className="sm:max-w-sm">
                    <DialogHeader>
                        <DialogTitle>Save board view</DialogTitle>
                        <DialogDescription>Keeps the current project, filters and density in this browser.</DialogDescription>
                    </DialogHeader>
                    <Input
                        value={viewName}
                        onChange={(event) => setViewName(event.target.value)}
                        placeholder="e.g. Shop · failed"
                        aria-label="View name"
                        onKeyDown={(event) => { if (event.key === 'Enter' && viewName.trim()) saveView(); }}
                    />
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setSaveViewOpen(false)}>Cancel</Button>
                        <Button onClick={saveView} disabled={!viewName.trim()}>Save view</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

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

function ColumnEmpty({ label }: { label: string }) {
    return <p className="rounded-md border border-dashed px-2 py-6 text-center text-xs text-muted-foreground">{label}</p>;
}

/** Backlog is one list until a card is lifted; then its three priority zones appear as drop targets. */
function BacklogLanes({ jobs, armed, onDrop, card }: {
    jobs: Record<PriorityLaneId, BoardJobRow[]>;
    armed: boolean;
    onDrop: (lane: PriorityLaneId) => (event: DragEvent<HTMLDivElement>) => void;
    card: (job: BoardJobRow) => ReactNode;
}) {
    const flat = PRIORITY_LANES.flatMap((lane) => jobs[lane.id]);
    if (!armed) {
        return flat.length
            ? <div className="flex flex-col gap-2">{flat.map(card)}</div>
            : <ColumnEmpty label={COLUMN_EMPTY.backlog} />;
    }
    return (
        <div className="flex flex-col gap-1.5">
            {PRIORITY_LANES.map((lane) => (
                <BoardDropZone
                    key={lane.id}
                    label={`${lane.label} · ${jobs[lane.id].length}`}
                    armed
                    onDrop={onDrop(lane.id)}
                    className="min-h-16 border-primary/40 bg-primary/5"
                >
                    <div className="grid gap-1 p-1">
                        {jobs[lane.id].length ? jobs[lane.id].map(card) : <p className="rounded border border-dashed border-primary/30 px-1 py-2 text-center text-xs text-muted-foreground">Drop here</p>}
                    </div>
                </BoardDropZone>
            ))}
        </div>
    );
}
