import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeftRightIcon, ExternalLinkIcon, GitCommitHorizontalIcon, GitCompareArrowsIcon, GitPullRequestIcon, InboxIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, Notice, PageHeader, SelectField, StatusBadge } from '@/components/app/kit';
import { RichText } from '@/components/rich-text';
import { apiBaseUrl, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { duration, FAILURE_LABEL, ROLE_LABEL, stateMeta, STATE_META } from '@/lib/format';
import { jobSettings, settingsDifferences, settingsHarnessLabel, settingsProviderLabel, type JobSettings } from '@/lib/job-settings-diff';
import { formatUsd } from '@/lib/observability';
import { buildSession, type JobEvent } from '@/lib/session';
import { changedFiles, checkOutcomes, differences, differencesAcross, roleNotes, type CompareJob } from './model';
import { PhaseComparison } from './phase-compare';

export type CompareSelection = { left?: string; right?: string };

const STATE_OPTIONS = Object.entries(STATE_META).map(([value, meta]) => ({ value, label: meta.label }));

/** Some jobs have no title: the ref people use on the platform is the next best name. */
const jobName = (job: Pick<CompareJob, 'issueTitle' | 'sourceRef'>) => job.issueTitle ?? job.sourceRef;

/** An absolute time with the exact ISO string on hover; '—' when the job never recorded it. */
function Time({ iso }: { iso: string | null }) {
    if (!iso) return <span className="text-muted-foreground">—</span>;
    return <time dateTime={iso} title={iso}>{new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>;
}

function CompareRow({ label, cells, differ = false }: { label: string; cells: ReactNode[]; differ?: boolean }) {
    return (
        <TableRow className={differ ? 'bg-warning/5' : undefined}>
            <TableHead scope="row" className="w-32 align-top text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</TableHead>
            {cells.map((cell, index) => <TableCell key={index} className="align-top">{cell}</TableCell>)}
        </TableRow>
    );
}

function StateCell({ job }: { job: CompareJob }) {
    const meta = stateMeta(job);
    return <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>;
}

function DurationCell({ job }: { job: CompareJob }) {
    if (job.durationMs !== null) return duration(job.durationMs);
    if (job.startedAt) return `${duration(Date.now() - new Date(job.startedAt).getTime())} so far`;
    return <span className="text-muted-foreground">—</span>;
}

/** Recorded spend for one column, from the costs API; unpriced models say so instead of pretending zero. */
function CostCell({ job }: { job: CompareJob }) {
    const query = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId: job.id } }), retry: false, staleTime: 60_000 });
    if (query.isLoading) return <span className="text-muted-foreground">…</span>;
    const cost = query.data;
    if (!cost) return <span className="text-muted-foreground">—</span>;
    if (!cost.priced || cost.costUsd === null) return <span className="text-muted-foreground" title={`${cost.calls} calls · no price configured`}>Unpriced</span>;
    return <span className="tabular-nums" title={`${cost.calls} calls · ${cost.inputTokens.toLocaleString()} in / ${cost.outputTokens.toLocaleString()} out`}>{formatUsd(cost.costUsd)}</span>;
}

function FilesCell({ job }: { job: CompareJob }) {
    const files = changedFiles(job);
    return files !== undefined ? `${files} file${files === 1 ? '' : 's'}` : <span className="text-muted-foreground">—</span>;
}

type DiffSummary = { files: Array<{ path: string; additions: number; deletions: number; status: string }>; total: number };

/** The published file list, loaded per column; the count in `validation` is shown while it loads or when there is none. */
function ChangedFilesCell({ job }: { job: CompareJob }) {
    const query = useQuery({
        queryKey: ['compare', 'diff', job.id],
        queryFn: async (): Promise<DiffSummary> => {
            const response = await fetch(`${apiBaseUrl}/agent-jobs/${job.id}/diff`, { credentials: 'include' });
            if (!response.ok) throw new Error(`Diff failed (${response.status})`);
            return (await response.json()) as DiffSummary;
        },
        retry: false,
    });
    const files = query.data?.files ?? [];
    if (!files.length) return <FilesCell job={job} />;
    return (
        <div className="grid max-h-48 gap-0.5 overflow-auto text-xs" aria-label="Changed files">
            {files.map((file) => (
                <span key={file.path} className="flex min-w-0 gap-1">
                    <span className="min-w-0 flex-1 truncate font-mono" title={file.path}>{file.path}</span>
                    <span className="shrink-0 text-success tabular-nums">+{file.additions}</span>
                    <span className="shrink-0 text-destructive tabular-nums">−{file.deletions}</span>
                </span>
            ))}
        </div>
    );
}

const CHECK_TONE = { passed: 'border-success/40 text-success', failed: 'border-destructive/40 text-destructive', skipped: 'text-muted-foreground', unknown: 'border-warning/40 text-warning' } as const;

function ChecksCell({ job }: { job: CompareJob }) {
    const checks = checkOutcomes(job);
    if (!checks.length) return <span className="text-muted-foreground">—</span>;
    return (
        <ul className="grid gap-1 text-xs">
            {checks.map((check) => (
                <li key={check.name} className="flex items-center gap-1.5">
                    <Badge variant="outline" className={CHECK_TONE[check.status]}>{check.status}</Badge>
                    <span className="min-w-0 truncate" title={check.detail}>{check.name}</span>
                </li>
            ))}
        </ul>
    );
}

function CommitCell({ job }: { job: CompareJob }) {
    const commit = typeof job.validation?.commitSha === 'string' ? job.validation.commitSha : '';
    return commit ? (
        <span className="inline-flex items-center gap-1.5 font-mono text-xs"><GitCommitHorizontalIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />{commit.slice(0, 7)}</span>
    ) : <span className="text-muted-foreground">—</span>;
}

function PullRequestCell({ job }: { job: CompareJob }) {
    const extras = Array.isArray(job.validation?.extraPublications) ? (job.validation.extraPublications as Array<Record<string, unknown>>) : [];
    if (job.pullRequestUrl) {
        return (
            <div className="grid gap-1">
                <a href={job.pullRequestUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
                    Open pull request <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                </a>
                {job.branchName ? <span className="text-xs text-muted-foreground">{job.branchName}</span> : null}
            </div>
        );
    }
    const linked = extras.flatMap((extra) => (typeof extra.pullRequestUrl === 'string' && extra.pullRequestUrl ? [{ url: extra.pullRequestUrl, repository: typeof extra.repository === 'string' ? extra.repository : 'Open' }] : []));
    if (linked.length) {
        return (
            <div className="grid gap-1">
                {linked.map((entry) => (
                    <a key={entry.url} href={entry.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
                        {entry.repository} <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                    </a>
                ))}
            </div>
        );
    }
    return <span className="inline-flex items-center gap-1 text-muted-foreground"><GitPullRequestIcon className="size-3.5" aria-hidden="true" />Nothing published</span>;
}

function FailureCell({ job }: { job: CompareJob }) {
    if (!job.failureKind && !job.failureMessage) return <span className="text-muted-foreground">—</span>;
    return (
        <div className="grid gap-1">
            {job.failureKind ? <Badge variant="outline" className="w-fit font-mono text-[10px] font-normal">{FAILURE_LABEL[job.failureKind] ?? job.failureKind}</Badge> : null}
            {job.failureMessage ? <p className="break-words text-sm text-muted-foreground">{job.failureMessage}</p> : null}
        </div>
    );
}

function ResultCell({ job }: { job: CompareJob }) {
    return job.resultSummary
        ? <div className="max-w-prose"><RichText markdown={job.resultSummary} /></div>
        : <span className="text-muted-foreground">No result summary recorded.</span>;
}

function NotesCell({ job }: { job: CompareJob }) {
    return (
        <ul className="grid gap-1 text-sm text-muted-foreground">
            {roleNotes(job).map((note) => <li key={note} className="flex gap-2"><span aria-hidden="true">·</span>{note}</li>)}
        </ul>
    );
}

/**
 * Side-by-side comparison of two or three jobs. The two named sides live in the URL (`?left=&right=`); a third is kept in
 * the URL too (`?third=`) so a three-way comparison survives a reload and a copy.
 */
export function ComparePage({ left, right, onSelect }: { left?: string | undefined; right?: string | undefined; onSelect: (next: CompareSelection) => void }) {
    const { isMember, isLoading: authLoading } = useAuth();
    const [mounted, setMounted] = useState(false);
    const [repository, setRepository] = useState('');
    const [state, setState] = useState('');
    const [third, setThird] = useState<string | undefined>(() => {
        if (typeof window === 'undefined') return undefined;
        return new URLSearchParams(window.location.search).get('third') ?? undefined;
    });
    useEffect(() => setMounted(true), []);
    const ready = mounted && isMember;

    const list = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), enabled: ready, refetchInterval: 60_000 });
    const leftQuery = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId: left ?? '' } }), enabled: ready && Boolean(left), retry: false });
    const rightQuery = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId: right ?? '' } }), enabled: ready && Boolean(right), retry: false });
    const thirdQuery = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId: third ?? '' } }), enabled: ready && Boolean(third), retry: false });
    const eventInput = (jobId: string | undefined) => ({ jobId: jobId ?? '', limit: 1000, tail: true });
    const leftEvents = useQuery({ ...orpc.agentJobs.events.queryOptions({ input: eventInput(left) }), enabled: ready && Boolean(left), retry: false });
    const rightEvents = useQuery({ ...orpc.agentJobs.events.queryOptions({ input: eventInput(right) }), enabled: ready && Boolean(right), retry: false });
    const thirdEvents = useQuery({ ...orpc.agentJobs.events.queryOptions({ input: eventInput(third) }), enabled: ready && Boolean(third), retry: false });

    const jobs = list.data?.jobs ?? [];
    const repositories = useMemo(() => [...new Set(jobs.map((job) => job.repositoryFullName))].sort(), [jobs]);
    const pickable = useMemo(
        () => jobs.filter((job) => (!repository || job.repositoryFullName === repository) && (!state || job.state === state)),
        [jobs, repository, state],
    );

    const leftJob = leftQuery.data?.job;
    const rightJob = rightQuery.data?.job;
    const thirdJob = thirdQuery.data?.job;
    const phaseRuns = useMemo(() => {
        const runs: Array<{ job: CompareJob; events: JobEvent[] }> = [];
        if (leftJob) runs.push({ job: leftJob, events: (leftEvents.data?.events ?? []) as JobEvent[] });
        if (rightJob) runs.push({ job: rightJob, events: (rightEvents.data?.events ?? []) as JobEvent[] });
        if (thirdJob) runs.push({ job: thirdJob, events: (thirdEvents.data?.events ?? []) as JobEvent[] });
        return runs;
    }, [leftJob, rightJob, thirdJob, leftEvents.data, rightEvents.data, thirdEvents.data]);
    const picked = [leftJob, rightJob, thirdJob].filter((job): job is CompareJob => Boolean(job));
    const pickedSettings = useMemo(
        () =>
            [
                leftJob ? jobSettings(leftJob, (leftEvents.data?.events ?? []) as JobEvent[], buildSession((leftEvents.data?.events ?? []) as JobEvent[], false)) : null,
                rightJob ? jobSettings(rightJob, (rightEvents.data?.events ?? []) as JobEvent[], buildSession((rightEvents.data?.events ?? []) as JobEvent[], false)) : null,
                thirdJob ? jobSettings(thirdJob, (thirdEvents.data?.events ?? []) as JobEvent[], buildSession((thirdEvents.data?.events ?? []) as JobEvent[], false)) : null,
            ].filter((settings): settings is JobSettings => settings !== null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [leftJob, rightJob, thirdJob, leftEvents.data, rightEvents.data, thirdEvents.data],
    );
    const settingsByJob = useMemo(() => new Map(pickedSettings.map((settings) => [settings.jobId, settings])), [pickedSettings]);
    const settingsFor = (job: CompareJob): JobSettings => settingsByJob.get(job.id) ?? jobSettings(job, [], {});
    const diffs = useMemo(
        () => [
            ...(picked.length >= 3 ? differencesAcross(picked) : leftJob && rightJob ? differences(leftJob, rightJob) : []),
            ...settingsDifferences(pickedSettings),
        ],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [leftJob, rightJob, thirdJob, pickedSettings],
    );
    const stateDiffers = new Set(picked.map((job) => job.state)).size > 1;
    const providerDiffers = new Set(picked.map((job) => settingsProviderLabel(settingsFor(job)))).size > 1;
    const durationDiffers = (() => {
        const known = picked.flatMap((job) => (typeof job.durationMs === 'number' && job.durationMs > 0 ? [job.durationMs] : []));
        return known.length === picked.length && known.length > 1 && Math.max(...known) / Math.min(...known) - 1 > 0.25;
    })();
    const fileCounts = picked.map(changedFiles);
    const filesDiffer = fileCounts.every((count) => count !== undefined) && new Set(fileCounts).size > 1;
    const checkSignature = picked.map((job) => checkOutcomes(job).map((check) => `${check.name}:${check.status}`).join('|'));
    const checksDiffer = new Set(checkSignature).size > 1;
    const harnessDiffer = new Set(picked.map((job) => settingsHarnessLabel(settingsFor(job)))).size > 1;
    const budgetDiffer = new Set(picked.map((job) => settingsFor(job).stepBudget)).size > 1;
    const stepsDiffer = new Set(picked.map((job) => settingsFor(job).stepCount)).size > 1;
    const timeoutDiffer = new Set(picked.map((job) => settingsFor(job).timeoutSeconds)).size > 1;
    const runtimeDiffer = new Set(picked.map((job) => settingsFor(job).workerRuntime)).size > 1;

    const optionsFor = (selected: string | undefined) => {
        const entries: Array<{ value: string; label: string }> = pickable.map((job) => ({ value: job.id, label: `${jobName(job)} · ${stateMeta(job).label}` }));
        // A job opened from a shared link may be older than the recent list: keep it selectable instead of blank.
        if (selected && !entries.some((entry) => entry.value === selected)) {
            const known = [leftJob, rightJob, thirdJob].find((job) => job?.id === selected);
            entries.unshift({ value: selected, label: known ? `${jobName(known)} · ${stateMeta(known).label}` : selected });
        }
        return entries;
    };

    const pick = (side: 'left' | 'right', value: string) =>
        onSelect(side === 'left' ? { left: value || undefined, right } : { left, right: value || undefined });
    const pickThird = (value: string) => {
        const next = value || undefined;
        setThird(next);
        const url = new URL(window.location.href);
        if (next) url.searchParams.set('third', next);
        else url.searchParams.delete('third');
        window.history.replaceState({}, '', url);
    };
    const swap = () => onSelect({ left: right, right: left });

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Compare jobs"
                description="Two or three jobs side by side: what ran, how long it took, what it changed, and what actually differs."
                actions={
                    <Button variant="outline" disabled={!left || !right} onClick={swap}>
                        <ArrowLeftRightIcon />Swap sides
                    </Button>
                }
            />

            <div className="flex flex-wrap items-end gap-3">
                <SelectField className="w-72" label="Left job" value={left ?? ''} options={optionsFor(left)} clearLabel="Choose a job" onChange={(value) => pick('left', String(value))} disabled={!ready} />
                <SelectField className="w-72" label="Right job" value={right ?? ''} options={optionsFor(right)} clearLabel="Choose a job" onChange={(value) => pick('right', String(value))} disabled={!ready} />
                <SelectField className="w-72" label="Third job (optional)" value={third ?? ''} options={optionsFor(third)} clearLabel="Compare only two" onChange={(value) => pickThird(String(value))} disabled={!ready} />
                <SelectField small className="w-52" label="Repository" value={repository} options={repositories.map((fullName) => ({ value: fullName, label: fullName }))} clearLabel="All repositories" onChange={setRepository} />
                <SelectField small className="w-44" label="State" value={state} options={STATE_OPTIONS} clearLabel="All states" onChange={setState} />
            </div>

            {mounted && !isMember && !authLoading ? (
                <Notice tone="info" title="Sign in to compare jobs">
                    A member session is needed to see job details.
                    <div className="mt-2"><Button asChild size="sm" variant="outline"><Link to="/">Go to jobs</Link></Button></div>
                </Notice>
            ) : !ready || list.isLoading ? (
                <div className="grid gap-3" aria-busy="true">
                    <Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" />
                </div>
            ) : list.isError ? (
                <Notice tone="err" title="Could not load recent jobs">
                    {list.error.message} <Button size="xs" variant="outline" onClick={() => void list.refetch()}>Retry</Button>
                </Notice>
            ) : !left || !right ? (
                <EmptyState
                    icon={<GitCompareArrowsIcon />}
                    title={left || right ? 'Pick one more job' : 'Pick two jobs to compare'}
                    action={<Button asChild size="sm" variant="outline"><Link to="/">Browse jobs</Link></Button>}
                >
                    {!jobs.length
                        ? 'No jobs have run yet. Once one does, it appears here.'
                        : pickable.length
                          ? 'Choose a job on each side, or a third one, or open a shared link with ?left=<job id>&right=<job id>&third=<job id>.'
                          : 'No recent job matches these filters. Try clearing the repository or state filter.'}
                </EmptyState>
            ) : leftQuery.isLoading || rightQuery.isLoading || (third && thirdQuery.isLoading) ? (
                <div className="grid gap-3" aria-busy="true">
                    <Skeleton className="h-8 w-64" /><Skeleton className="h-64" />
                </div>
            ) : leftQuery.error || rightQuery.error || (third && thirdQuery.error) ? (
                <Notice tone="err" title="Could not load all the jobs">
                    {leftQuery.error?.message ?? rightQuery.error?.message ?? thirdQuery.error?.message}
                    <div className="mt-2 flex gap-2">
                        <Button size="sm" variant="outline" onClick={() => { void leftQuery.refetch(); void rightQuery.refetch(); void thirdQuery.refetch(); }}>Retry</Button>
                        <Button size="sm" variant="outline" onClick={() => onSelect({})}>Clear the comparison</Button>
                    </div>
                </Notice>
            ) : leftJob && rightJob && (!third || thirdJob) ? (
                <>
                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2 [&_svg]:size-4"><GitCompareArrowsIcon />What differs</CardTitle>
                        </CardHeader>
                        <CardContent>
                            {diffs.length ? (
                                <ul className="grid gap-2">
                                    {diffs.map((difference) => (
                                        <li key={difference.label} className="flex items-start gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
                                            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                                            <span><span className="font-medium">{difference.label}</span> {difference.detail}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="text-sm text-muted-foreground">No meaningful differences: same state, a similar duration, and the same changed-file count and provider.</p>
                            )}
                        </CardContent>
                    </Card>

                    <Card>
                        <CardContent className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="w-32">Field</TableHead>
                                        {picked.map((job) => (
                                            <TableHead key={job.id}>
                                                <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="font-medium underline-offset-4 hover:underline">{jobName(job)}</Link>
                                                <p className="text-xs font-normal text-muted-foreground">{job.sourceRef}</p>
                                            </TableHead>
                                        ))}
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    <CompareRow label="State" differ={stateDiffers} cells={picked.map((job) => <StateCell key={job.id} job={job} />)} />
                                    <CompareRow label="Role" cells={picked.map((job) => <Badge key={job.id} variant="secondary">{ROLE_LABEL[job.role] ?? job.role}</Badge>)} />
                                    <CompareRow label="Harness" differ={harnessDiffer} cells={picked.map((job) => <span key={job.id}>{settingsHarnessLabel(settingsFor(job))}</span>)} />
                                    <CompareRow label="Provider / model" differ={providerDiffers} cells={picked.map((job) => <span key={job.id}>{settingsProviderLabel(settingsFor(job)) || '—'}</span>)} />
                                    <CompareRow label="Step budget" differ={budgetDiffer} cells={picked.map((job) => <span key={job.id} className="tabular-nums">{settingsFor(job).stepBudget ?? '—'}</span>)} />
                                    <CompareRow label="Steps used" differ={stepsDiffer} cells={picked.map((job) => <span key={job.id} className="tabular-nums">{settingsFor(job).stepCount ?? '—'}</span>)} />
                                    <CompareRow label="Timeout" differ={timeoutDiffer} cells={picked.map((job) => <span key={job.id} className="tabular-nums">{settingsFor(job).timeoutSeconds ? `${settingsFor(job).timeoutSeconds}s` : '—'}</span>)} />
                                    <CompareRow label="Worker runtime" differ={runtimeDiffer} cells={picked.map((job) => <span key={job.id}>{settingsFor(job).workerRuntime ?? '—'}</span>)} />
                                    <CompareRow label="Duration" differ={durationDiffers} cells={picked.map((job) => <DurationCell key={job.id} job={job} />)} />
                                    <CompareRow label="Cost" cells={picked.map((job) => <CostCell key={job.id} job={job} />)} />
                                    <CompareRow label="Started" cells={picked.map((job) => <Time key={job.id} iso={job.startedAt} />)} />
                                    <CompareRow label="Finished" cells={picked.map((job) => <Time key={job.id} iso={job.finishedAt} />)} />
                                    <CompareRow label="Changed files" differ={filesDiffer} cells={picked.map((job) => <ChangedFilesCell key={job.id} job={job} />)} />
                                    <CompareRow label="Checks" differ={checksDiffer} cells={picked.map((job) => <ChecksCell key={job.id} job={job} />)} />
                                    <CompareRow label="Commit" cells={picked.map((job) => <CommitCell key={job.id} job={job} />)} />
                                    <CompareRow label="Pull request" cells={picked.map((job) => <PullRequestCell key={job.id} job={job} />)} />
                                    <CompareRow label="Failure" cells={picked.map((job) => <FailureCell key={job.id} job={job} />)} />
                                    <CompareRow label="Result" cells={picked.map((job) => <ResultCell key={job.id} job={job} />)} />
                                    <CompareRow label="Role notes" cells={picked.map((job) => <NotesCell key={job.id} job={job} />)} />
                                </TableBody>
                            </Table>
                        </CardContent>
                    </Card>

                    <PhaseComparison runs={phaseRuns} />
                </>
            ) : (
                <EmptyState icon={<InboxIcon />} title="One of these jobs could not be found">
                    It may have been removed. Clear the comparison and pick two or three recent jobs.
                    <div className="mt-2"><Button size="sm" variant="outline" onClick={() => onSelect({})}>Clear the comparison</Button></div>
                </EmptyState>
            )}
        </div>
    );
}
