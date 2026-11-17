import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import type { InferContractRouterInputs, InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { BellIcon, BookmarkIcon, DownloadIcon, InboxIcon, PinIcon, SearchIcon, SparklesIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { EmptyState, Field, LoadingButton, Notice, PageHeader, SelectField, StatusBadge, UserAvatar, toast } from '@/components/app/kit';
import { BatchDashboard } from '@/components/job/batch-dashboard';
import { DensityToggle } from '@/components/job/density-toggle';
import { JobsTable, type JobRow as JobSummary } from '@/components/job/job-row';
import { TeamSavedViews } from '@/components/job/team-saved-views';
import { useJobPins } from '@/components/job/job-pin';
import { ListBulkActions } from '@/components/job/list-bulk-actions';
import { QueueConsole } from '@/components/job/queue-console';
import { SessionSearchDialog } from '@/components/job/session-search';
import { orpc, invalidateRouters } from '@/lib/api';
import { jobQuestion, openAssistant } from '@/lib/assistant';
import { useAuth } from '@/lib/auth';
import { readJobDensity, writeJobDensity, type JobDensity } from '@/lib/job-density';
import { byRole, jobsToCsv, readSavedViews, readViewMode, toggleAll, toggleId, writeSavedViews, writeViewMode, type JobViewMode, type SavedView } from '@/lib/job-list';
import { nestJobs, type JobTreeRow } from '@/lib/job-tree';
import { pinnedOnly } from '@/lib/job-pins';
import { announceWatchChange, onWatchChange, readWatched, unwatchJob, writeWatched, type WatchedJob } from '@/lib/job-watch';
import { ROLE_LABEL, STATE_META, relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

type JobRow = InferContractRouterOutputs<AppContract>['agentJobs']['list']['jobs'][number];

/** Filters, search, sort and density live in the URL so a link reopens the same table. */
export type JobsSearch = { q?: string; state?: string; repository?: string; role?: string; sort?: 'updatedAt'; density?: JobDensity };

const pageText = (value: unknown, max: number): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);

export const Route = createFileRoute('/')({
    validateSearch: (search: Record<string, unknown>): JobsSearch => ({
        q: pageText(search.q, 120),
        state: typeof search.state === 'string' && STATE_META[search.state] ? search.state : undefined,
        repository: pageText(search.repository, 200),
        role: typeof search.role === 'string' && ROLE_LABEL[search.role] ? search.role : undefined,
        sort: search.sort === 'updatedAt' ? 'updatedAt' : undefined,
        density: search.density === 'compact' ? 'compact' : undefined,
    }),
    head: () => ({ meta: [{ title: 'Jobs · Agent Platform' }] }),
    component: JobsPage,
});

const STATE_OPTIONS = (['QUEUED', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'] as const).map((value) => ({
    value,
    label: STATE_META[value].label,
}));

const ROLE_OPTIONS = Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }));

const PAGE_SIZE = 25;

function JobsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { canWrite, isMember, status } = useAuth();
    const navigate = useNavigate();
    const searchParams = Route.useSearch();
    const state = searchParams.state ?? '';
    const repository = searchParams.repository ?? '';
    const role = searchParams.role ?? '';
    const sort = searchParams.sort ?? 'createdAt';
    const query = searchParams.q ?? '';
    const [search, setSearch] = useState(query);
    const [offset, setOffset] = useState(0);
    const [selected, setSelected] = useState<string[]>([]);
    const [assignOpen, setAssignOpen] = useState(false);
    const [saved, setSaved] = useState<SavedView[]>([]);
    const [saveOpen, setSaveOpen] = useState(false);
    const [watched, setWatched] = useState<WatchedJob[]>([]);
    const [mode, setMode] = useState<JobViewMode>('tree');
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
    const [pinnedView, setPinnedView] = useState(false);
    const [storedDensity, setStoredDensity] = useState<JobDensity>('comfortable');
    const [queueOpen, setQueueOpen] = useState(false);
    const density = searchParams.density ?? storedDensity;
    const jobPins = useJobPins(status?.user?.login);
    const pins = jobPins.pins;

    // One writer for the URL: it merges, so an unknown param someone else put there survives.
    const updateSearch = (next: Partial<JobsSearch>) => void navigate({ to: '/', search: (previous) => ({ ...previous, ...next }), replace: true });

    useEffect(() => setSaved(readSavedViews()), []);
    useEffect(() => setMode(readViewMode()), []);
    useEffect(() => setStoredDensity(readJobDensity()), []);
    useEffect(() => {
        const sync = () => setWatched(readWatched());
        sync();
        return onWatchChange(sync);
    }, []);
    // The URL wins when it changes (a saved view, a link, the back button); typing keeps its own input state.
    useEffect(() => {
        setSearch((current) => (current.trim() === query ? current : query));
    }, [query]);
    useEffect(() => {
        const next = search.trim();
        if (next === query) return;
        const id = window.setTimeout(() => updateSearch({ q: next || undefined }), 250);
        return () => window.clearTimeout(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- updateSearch only forwards to the stable navigate
    }, [search, query]);

    const ready = mounted && isMember;
    // There is no primary platform: the bots are those of every enabled platform, and the filter lists the configured projects.
    const host = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: ready });
    const configured = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: ready });
    const bots = (host.data?.platforms ?? []).flatMap((platform) => (platform.enabled && platform.bot ? [{ platform: platform.name, ...platform.bot }] : []));
    const health = useQuery({ ...orpc.agentJobs.runtimeHealth.queryOptions({ input: {} }), enabled: ready, refetchInterval: 30_000 });

    const filters: InferContractRouterInputs<AppContract>['agentJobs']['list'] = { ...(state ? { state: state as never } : {}), ...(repository ? { repositoryFullName: repository } : {}), ...(query ? { query } : {}), sortBy: sort };
    // Live updates arrive over SSE (`/agent-events/stream`); the interval is only a safety net.
    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { ...filters, limit: PAGE_SIZE, offset } }),
        enabled: ready,
        refetchInterval: 30_000,
    });
    const recent = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), refetchInterval: 60_000 });

    // Sub-agents per parent, from the jobs already loaded (no extra request): a parent far outside them may undercount.
    const childCounts = useMemo(() => {
        const seen = new Map<string, JobRow>();
        for (const job of [...(recent.data?.jobs ?? []), ...(jobs.data?.jobs ?? [])]) seen.set(job.id, job);
        const counts = new Map<string, number>();
        for (const job of seen.values()) if (job.parentJobId) counts.set(job.parentJobId, (counts.get(job.parentJobId) ?? 0) + 1);
        return counts;
    }, [recent.data, jobs.data]);

    const repositories = [...new Set((configured.data?.repositories ?? []).map((entry) => entry.repositoryFullName))].sort().map((fullName) => ({ fullName }));
    const total = jobs.data?.total ?? 0;
    // The API has no role or pin filter: both narrow the rows already loaded on this page.
    const roleShown = byRole(jobs.data?.jobs ?? [], role);
    const shown = pinnedView ? pinnedOnly(roleShown, pins) : roleShown;
    // Tree mode nests children under the parents on this page; filters, sort and pagination still decide the rows.
    const rows: JobTreeRow<JobSummary>[] = mode === 'tree'
        ? nestJobs(shown, collapsed)
        : shown.map((job) => ({ job, depth: 0, childCount: 0, parentOutside: false }));
    const filtered = Boolean(state || repository || query || role || pinnedView);
    const changeMode = (next: JobViewMode) => {
        setMode(next);
        writeViewMode(next);
    };
    const changeDensity = (next: JobDensity) => {
        setStoredDensity(next);
        writeJobDensity(next);
        updateSearch({ density: next });
    };
    const toggleCollapse = (id: string) => setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });
    const clearFilters = () => {
        setSearch('');
        setPinnedView(false);
        setOffset(0);
        updateSearch({ q: undefined, state: undefined, repository: undefined, role: undefined });
    };

    // A different filter or page makes the previous ticks meaningless.
    useEffect(() => setSelected([]), [state, repository, role, query, sort, offset, pinnedView]);

    const applySaved = (entry: SavedView) => {
        setSearch(entry.query);
        setOffset(0);
        updateSearch({
            state: entry.state || undefined,
            repository: entry.repository || undefined,
            role: entry.role || undefined,
            q: entry.query.trim() || undefined,
            sort: entry.sort === 'updatedAt' ? 'updatedAt' : undefined,
        });
    };
    const persistSaved = (next: SavedView[]) => {
        setSaved(next);
        writeSavedViews(next);
    };
    const exportCsv = () => {
        const blob = new Blob(['\uFEFF', jobsToCsv(shown)], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `jobs-${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const allShownSelected = shown.length > 0 && shown.every((job) => selected.includes(job.id));
    const someShownSelected = shown.some((job) => selected.includes(job.id));
    const unwatch = (id: string) => {
        const next = unwatchJob(watched, id);
        setWatched(next);
        writeWatched(next);
        announceWatchChange();
    };
    const watchedIds = new Set(watched.map((entry) => entry.id));
    const recentById = new Map((recent.data?.jobs ?? []).map((job) => [job.id, job] as const));

    return (
        <div className="grid gap-4">
            <PageHeader
                title="Jobs"
                description={bots.length ? `Everything ${bots.map((bot) => bot.handle).join(', ')} ${bots.length > 1 ? 'are' : 'is'} working on, or has worked on.` : 'Work the bot picks up from your platforms shows up here.'}
                actions={
                    <>
                        <ToggleGroup type="single" variant="outline" value="list" aria-label="Jobs views">
                            <ToggleGroupItem value="list" asChild className="h-8 px-3 text-xs">
                                <Link to="/">List</Link>
                            </ToggleGroupItem>
                            <ToggleGroupItem value="board" asChild className="h-8 px-3 text-xs">
                                <Link to="/board">Board</Link>
                            </ToggleGroupItem>
                        </ToggleGroup>
                        {health.data ? (
                            <span title={health.data.workerRuntime.detail ?? undefined}>
                                <StatusBadge tone={health.data.workerRuntime.ok ? 'ok' : 'err'}>
                                    {health.data.workerRuntime.ok ? `Runtime: ${health.data.workerRuntime.name}` : `Runtime down: ${health.data.workerRuntime.name}`}
                                </StatusBadge>
                            </span>
                        ) : null}
                        <Button variant="outline" onClick={() => setSessionSearchOpen(true)}>
                            <SearchIcon />Search sessions
                        </Button>
                        <Button variant="outline" onClick={() => openAssistant({ prompt: 'Which jobs need my attention? Show what is running, queued or failed, and what to do next.' })}>
                            <SparklesIcon />Ask assistant
                        </Button>
                        <Button disabled={!canWrite || !bots.length} title={canWrite ? undefined : 'Read-only access'} onClick={() => setAssignOpen(true)}>
                            Assign work
                        </Button>
                    </>
                }
            />

            {pins.length ? (
                <div className="flex flex-wrap items-center gap-1.5" aria-label="Pinned jobs">
                    <span className="flex items-center gap-1 text-xs text-muted-foreground"><PinIcon className="size-3.5" aria-hidden="true" />Pinned</span>
                    {pins.map((pin) => (
                        <span key={pin.id} className="inline-flex max-w-64 items-center gap-1 rounded-full border bg-card py-1 pr-2 pl-2.5 text-xs shadow-xs" title={pin.note || pin.title || pin.sourceRef}>
                            <Link to="/jobs/$jobId" params={{ jobId: pin.id }} className="min-w-0 truncate font-medium hover:underline">
                                {pin.title ?? pin.sourceRef}
                            </Link>
                            {pin.note ? <BookmarkIcon className="size-3 shrink-0 text-warning" aria-label="Has a private note" /> : null}
                        </span>
                    ))}
                </div>
            ) : null}

            {watched.length ? (
                <div className="flex flex-wrap items-center gap-1.5" aria-label="Watched jobs">
                    <span className="flex items-center gap-1 text-xs text-muted-foreground"><BellIcon className="size-3.5" aria-hidden="true" />Watching</span>
                    {watched.map((entry) => {
                        const live = recentById.get(entry.id);
                        const liveState = live?.state ?? entry.state;
                        const meta = liveState ? STATE_META[liveState] : null;
                        return (
                            <span key={entry.id} className="inline-flex items-center gap-1 rounded-full border bg-card py-1 pr-1 pl-2.5 text-xs shadow-xs">
                                <Link to="/jobs/$jobId" params={{ jobId: entry.id }} className="max-w-48 truncate font-medium hover:underline" title={entry.title}>
                                    {live?.issueTitle ?? entry.title}
                                </Link>
                                {meta ? <span className={cn('size-1.5 shrink-0 rounded-full', meta.tone === 'ok' ? 'bg-success' : meta.tone === 'err' ? 'bg-destructive' : meta.tone === 'warn' ? 'bg-warning' : 'bg-info')} title={meta.label} aria-label={meta.label} /> : null}
                                <button type="button" className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" aria-label={`Stop watching ${entry.title}`} onClick={() => unwatch(entry.id)}>
                                    <XIcon className="size-3" />
                                </button>
                            </span>
                        );
                    })}
                </div>
            ) : null}

            <TeamSavedViews
                localViews={saved}
                draft={{ state, repository, query: search.trim(), role, sort }}
                open={saveOpen}
                onOpenChange={setSaveOpen}
                onApply={applySaved}
                onSaveLocal={persistSaved}
            />

            {host.isError ? (
                <Notice tone="err" title="Cannot reach the platform">
                    {host.error.message} <Button size="xs" variant="outline" onClick={() => void host.refetch()}>Retry</Button>
                </Notice>
            ) : !host.isLoading && !bots.length ? (
                <Notice tone="info" title="No bot yet">
                    Turn on a platform and connect its bot, then tag it where your work lives, or hand it work from here.{' '}
                    <Link to="/bot" className="underline underline-offset-4">Set up a platform →</Link>
                </Notice>
            ) : null}

            <details className="rounded-lg border bg-card/40" open={queueOpen} onToggle={(event) => setQueueOpen(event.currentTarget.open)}>
                <summary className="cursor-pointer px-3 py-2 text-sm text-muted-foreground select-none">
                    Queue console <span className="text-xs">· claim order, holds and priorities</span>
                </summary>
                {queueOpen ? <div className="border-t p-2"><QueueConsole /></div> : null}
            </details>

            <Card>
                <CardHeader>
                    <CardTitle>Jobs</CardTitle>
                    <CardDescription>{role ? `${shown.length} on this page · ` : ''}{total} total</CardDescription>
                    <CardAction className="flex flex-wrap items-center gap-2">
                        <div className="relative">
                            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                            <Input
                                value={search}
                                onChange={(event) => { setSearch(event.target.value); setOffset(0); }}
                                placeholder="Search jobs…"
                                aria-label="Search jobs"
                                className="h-8 w-52 pr-7 pl-7 text-sm"
                            />
                            {search ? (
                                <button type="button" className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-muted" aria-label="Clear the search" onClick={() => { setSearch(''); setOffset(0); updateSearch({ q: undefined }); }}>
                                    <XIcon className="size-3.5" />
                                </button>
                            ) : null}
                        </div>
                        <SelectField
                            small
                            className="w-40"
                            value={state}
                            options={STATE_OPTIONS}
                            clearLabel="All states"
                            onChange={(value) => { updateSearch({ state: value || undefined }); setOffset(0); }}
                        />
                        <SelectField
                            small
                            className="w-48"
                            value={repository}
                            options={repositories.map((repo) => ({ value: repo.fullName, label: repo.fullName }))}
                            clearLabel="All repositories"
                            onChange={(value) => { updateSearch({ repository: value || undefined }); setOffset(0); }}
                        />
                        <SelectField
                            small
                            className="w-40"
                            value={role}
                            options={ROLE_OPTIONS}
                            clearLabel="All roles"
                            onChange={(value) => { updateSearch({ role: value || undefined }); setOffset(0); }}
                        />
                        <SelectField
                            small
                            className="w-36"
                            value={sort}
                            options={[{ value: 'createdAt', label: 'Newest first' }, { value: 'updatedAt', label: 'Recently updated' }]}
                            onChange={(value) => { updateSearch({ sort: value === 'updatedAt' ? 'updatedAt' : undefined }); setOffset(0); }}
                        />
                        <DensityToggle value={density} onChange={changeDensity} />
                        <ToggleGroup type="single" variant="outline" value={mode} onValueChange={(value) => value && changeMode(value as JobViewMode)} aria-label="List layout">
                            <ToggleGroupItem value="tree" className="h-8 px-2 text-xs" title="Nest sub-agents under their parent">Tree</ToggleGroupItem>
                            <ToggleGroupItem value="flat" className="h-8 px-2 text-xs" title="One row per job">Flat</ToggleGroupItem>
                        </ToggleGroup>
                        <Button size="sm" variant={pinnedView ? 'default' : 'outline'} aria-pressed={pinnedView} disabled={!pins.length} title={pins.length ? 'Show only pinned jobs on this page' : 'Pin a job first'} onClick={() => { setPinnedView((value) => !value); setOffset(0); }}>
                            <PinIcon />Pinned{pins.length ? ` ${pins.length}` : ''}
                        </Button>
                        <Button size="sm" variant="outline" disabled={!shown.length} onClick={exportCsv} title="Download the jobs shown here as CSV">
                            <DownloadIcon /><span className="hidden lg:inline">Export</span>
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setSaveOpen(true)} title="Save these filters in this browser">
                            <BookmarkIcon /><span className="hidden lg:inline">Save view</span>
                        </Button>
                    </CardAction>
                </CardHeader>
                <CardContent>
                    {jobs.isLoading || !mounted ? (
                        <div className="grid gap-3">
                            <Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" />
                        </div>
                    ) : jobs.isError ? (
                        <Notice tone="err" title="Could not load jobs">
                            {jobs.error.message} <Button size="xs" variant="outline" onClick={() => void jobs.refetch()}>Retry</Button>
                        </Notice>
                    ) : !shown.length ? (
                        <EmptyState
                            icon={<InboxIcon />}
                            title={filtered ? 'No job matches these filters' : 'No runs yet'}
                            action={filtered ? <Button size="sm" variant="outline" onClick={clearFilters}>Clear filters</Button> : undefined}
                        >
                            {filtered ? 'Clear the search and filters to see every run again.' : bots.length ? `Mention ${bots[0].handle} on an item, apply its label, or use Assign work.` : 'Once a bot exists, mentions, labels and assignments create jobs.'}
                        </EmptyState>
                    ) : (
                        <>
                            <ListBulkActions
                                rows={shown}
                                selected={selected}
                                onClear={() => setSelected([])}
                                onCompare={() => void navigate({ to: '/job-compare', search: { left: selected[0], right: selected[1] } })}
                            />
                            <BatchDashboard rows={shown} selected={selected} />
                            <JobsTable
                                rows={rows}
                                tree={mode === 'tree'}
                                density={density}
                                collapsed={collapsed}
                                onToggleCollapse={toggleCollapse}
                                childCounts={childCounts}
                                watchedIds={watchedIds}
                                pinnedIds={new Set(pins.map((pin) => pin.id))}
                                onTogglePin={(job) => void jobPins.toggle(job)}
                                selected={selected}
                                allSelected={allShownSelected}
                                someSelected={someShownSelected}
                                onToggle={(id) => setSelected(toggleId(selected, id))}
                                onToggleAll={() => setSelected(toggleAll(selected, shown.map((job) => job.id)))}
                            />
                        </>
                    )}
                </CardContent>
                {total > PAGE_SIZE ? (
                    <CardFooter className="justify-between">
                        <span className="text-sm text-muted-foreground">{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}</span>
                        <div className="flex gap-2">
                            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
                            <Button size="sm" variant="outline" disabled={!jobs.data?.hasMore} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
                        </div>
                    </CardFooter>
                ) : null}
            </Card>

            {assignOpen ? <AssignWorkDialog onClose={() => setAssignOpen(false)} /> : null}
            <SessionSearchDialog open={sessionSearchOpen} onOpenChange={setSessionSearchOpen} repositories={repositories.map((repo) => repo.fullName)} />
        </div>
    );
}

const ROLE_TEXT: Record<string, string> = { issue_solver: 'Solve it', code_reviewer: 'Review it', issue_triage: 'Triage it', qa_tester: 'Test it' };

/**
 * Hand work to the bot from the dashboard: pick a repository, then a real open issue or PR (no typing).
 * Every choice is filtered by policy (repositories, kinds, roles, items); the server enforces the same rules.
 */
function AssignWorkDialog({ onClose }: { onClose: () => void }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const options = useQuery(orpc.agentJobs.assignOptions.queryOptions({ input: {} }));
    // A place is a repository or project on one platform: the two are chosen together.
    const [placeKey, setPlaceKey] = useState('');
    const [kind, setKind] = useState<'issue' | 'pull_request'>('issue');
    const [number, setNumber] = useState<number | ''>('');
    const [role, setRole] = useState('');
    const [showBlocked, setShowBlocked] = useState(false);

    const repos = options.data?.repositories ?? [];
    const placeOf = (repo: { platform: string; repositoryFullName: string }) => `${repo.platform}\u0000${repo.repositoryFullName}`;
    const policy = repos.find((repo) => placeOf(repo) === placeKey);
    const repository = policy?.repositoryFullName ?? '';
    const platform = policy?.platform;
    const severalPlatforms = new Set(repos.map((repo) => repo.platform)).size > 1;
    const kinds = policy?.kinds ?? [];
    // The kind follows the policy: if the chosen one is not allowed here, fall back to one that is.
    const activeKind = kinds.includes(kind) ? kind : (kinds[0] ?? kind);

    const items = useQuery({
        ...orpc.agentJobs.assignItems.queryOptions({ input: { platform, repositoryFullName: repository, kind: activeKind } }),
        enabled: Boolean(repository) && kinds.includes(activeKind) && Boolean(policy?.codeTarget),
    });
    const create = useMutation(
        orpc.agentJobs.create.mutationOptions({
            onSuccess: ({ job }) => {
                void invalidateRouters(queryClient, 'agentJobs');
                toast.success('The bot is on it');
                onClose();
                void navigate({ to: '/jobs/$jobId', params: { jobId: job.id } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const all = items.data?.items ?? [];
    const eligible = all.filter((item) => item.eligible);
    const blocked = all.filter((item) => !item.eligible);
    const chosen = eligible.find((item) => item.number === number);
    const roles = chosen?.roles ?? [];
    const effectiveRole = roles.includes(role as never) ? role : (roles[0] ?? '');
    const noun = activeKind === 'issue' ? 'issues' : 'pull/merge requests';

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Assign work to the bot</DialogTitle>
                    <DialogDescription>Only what the policies allow is offered here.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    {options.isLoading ? (
                        <Skeleton className="h-9" />
                    ) : !repos.length ? (
                        <Notice tone="info" title="Nothing can be assigned yet">
                            Turn the bot on for a repository under <Link to="/repositories" className="underline underline-offset-4">Policies</Link>, and allow it to work on issues or pull/merge requests.
                        </Notice>
                    ) : (
                        <SelectField
                            label="Where"
                            value={placeKey}
                            placeholder="Choose a repository or project…"
                            options={repos.map((repo) => ({ value: placeOf(repo), label: severalPlatforms ? `${repo.platformName} · ${repo.repositoryFullName}` : repo.repositoryFullName }))}
                            onChange={(value) => { setPlaceKey(value); setNumber(''); }}
                            hint={
                                policy
                                    ? `Uses ${policy.provider}${policy.model ? ` · ${policy.model}` : ''}${policy.codeTarget ? `, working in ${policy.codeTarget.plugin}: ${policy.codeTarget.repository}` : ''}.`
                                    : undefined
                            }
                        />
                    )}
                    {policy && !policy.codeTarget ? (
                        <Notice tone="warn" title="No code repository yet">
                            {policy.repositoryFullName} has nowhere to apply the work. Bind it to a repository under <Link to="/repositories" className="underline underline-offset-4">Policies</Link>.
                        </Notice>
                    ) : null}
                    {policy?.codeTarget ? (
                        <Field label="What kind of work?">
                            <ToggleGroup
                                type="single"
                                variant="outline"
                                value={activeKind}
                                onValueChange={(value) => {
                                    if (value) { setKind(value as 'issue' | 'pull_request'); setNumber(''); }
                                }}
                            >
                                {kinds.map((value) => (
                                    <ToggleGroupItem key={value} value={value}>{value === 'issue' ? 'Issue' : 'Pull/merge request'}</ToggleGroupItem>
                                ))}
                            </ToggleGroup>
                        </Field>
                    ) : null}
                    {policy?.codeTarget ? (
                        items.isLoading ? (
                            <Skeleton className="h-9" />
                        ) : items.error ? (
                            <Notice tone="err">{items.error.message}</Notice>
                        ) : !all.length ? (
                            <Notice tone="info">No open {noun} in {repository}.</Notice>
                        ) : (
                            <>
                                {eligible.length ? (
                                    <SelectField
                                        label={activeKind === 'issue' ? 'Issue' : 'Pull/merge request'}
                                        value={number}
                                        placeholder="Choose one…"
                                        options={eligible.map((item) => ({ value: item.number, label: `${item.ref} · ${item.title}` }))}
                                        onChange={setNumber}
                                        hint={chosen ? `Opened by ${chosen.author ?? 'someone'} · updated ${relativeTime(chosen.updatedAt)}${chosen.projects.length ? ` · project ${chosen.projects.join(', ')}` : ''}` : undefined}
                                    />
                                ) : (
                                    <Notice tone="warn" title="Nothing here is allowed right now">Open {noun} exist, but the policies keep the bot off all of them.</Notice>
                                )}
                                {roles.length > 1 ? (
                                    <SelectField label="What should it do?" value={effectiveRole} options={roles.map((value) => ({ value, label: ROLE_LABEL[value] ?? value }))} onChange={(value) => setRole(value)} />
                                ) : null}
                                {blocked.length ? (
                                    <div className="grid gap-2">
                                        <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setShowBlocked(!showBlocked)}>
                                            {showBlocked ? 'Hide' : 'Show'} {blocked.length} kept out by policy
                                        </Button>
                                        {showBlocked ? (
                                            <ul className="grid max-h-48 gap-2 overflow-y-auto rounded-md border p-2">
                                                {blocked.map((item) => (
                                                    <li key={item.number} className="text-sm">
                                                        <p className="font-medium">#{item.number} · {item.title}</p>
                                                        <p className="text-xs text-muted-foreground">{item.reason}</p>
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : null}
                                    </div>
                                ) : null}
                            </>
                        )
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton
                        loading={create.isPending}
                        disabled={!repository || !chosen || !effectiveRole}
                        onClick={() =>
                            chosen &&
                            create.mutate({
                                platform,
                                repositoryFullName: repository,
                                issueNumber: chosen.number,
                                issueTitle: chosen.title,
                                issueUrl: chosen.url,
                                targetType: activeKind,
                                role: effectiveRole as never,
                            })
                        }
                    >
                        {ROLE_TEXT[effectiveRole] ?? 'Hand it over'}
                    </LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
