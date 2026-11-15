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
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { duration, FAILURE_LABEL, ROLE_LABEL, stateMeta, STATE_META } from '@/lib/format';
import { changedFiles, differences, providerLabel, roleNotes, type CompareJob } from './model';

export type CompareSelection = { left?: string; right?: string };

const STATE_OPTIONS = Object.entries(STATE_META).map(([value, meta]) => ({ value, label: meta.label }));

/** Some jobs have no title: the ref people use on the platform is the next best name. */
const jobName = (job: Pick<CompareJob, 'issueTitle' | 'sourceRef'>) => job.issueTitle ?? job.sourceRef;

/** An absolute time with the exact ISO string on hover; '—' when the job never recorded it. */
function Time({ iso }: { iso: string | null }) {
    if (!iso) return <span className="text-muted-foreground">—</span>;
    return <time dateTime={iso} title={iso}>{new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>;
}

function CompareRow({ label, left, right }: { label: string; left: ReactNode; right: ReactNode }) {
    return (
        <TableRow>
            <TableHead scope="row" className="w-32 align-top text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</TableHead>
            <TableCell className="align-top">{left}</TableCell>
            <TableCell className="align-top">{right}</TableCell>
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

function FilesCell({ job }: { job: CompareJob }) {
    const files = changedFiles(job);
    return files !== undefined ? `${files} file${files === 1 ? '' : 's'}` : <span className="text-muted-foreground">—</span>;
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
 * Side-by-side comparison of two jobs. Selection lives in the URL (`?left=&right=`) so a comparison can be shared;
 * the pickers list the recent jobs, narrowed by repository and state without another request.
 */
export function ComparePage({ left, right, onSelect }: { left?: string | undefined; right?: string | undefined; onSelect: (next: CompareSelection) => void }) {
    const { isMember, isLoading: authLoading } = useAuth();
    const [mounted, setMounted] = useState(false);
    const [repository, setRepository] = useState('');
    const [state, setState] = useState('');
    useEffect(() => setMounted(true), []);
    const ready = mounted && isMember;

    const list = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), enabled: ready, refetchInterval: 60_000 });
    const leftQuery = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId: left ?? '' } }), enabled: ready && Boolean(left), retry: false });
    const rightQuery = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId: right ?? '' } }), enabled: ready && Boolean(right), retry: false });

    const jobs = list.data?.jobs ?? [];
    const repositories = useMemo(() => [...new Set(jobs.map((job) => job.repositoryFullName))].sort(), [jobs]);
    const pickable = useMemo(
        () => jobs.filter((job) => (!repository || job.repositoryFullName === repository) && (!state || job.state === state)),
        [jobs, repository, state],
    );

    const leftJob = leftQuery.data?.job;
    const rightJob = rightQuery.data?.job;
    const diffs = useMemo(() => (leftJob && rightJob ? differences(leftJob, rightJob) : []), [leftJob, rightJob]);

    const optionsFor = (selected: string | undefined) => {
        const entries: Array<{ value: string; label: string }> = pickable.map((job) => ({ value: job.id, label: `${jobName(job)} · ${stateMeta(job).label}` }));
        // A job opened from a shared link may be older than the recent list: keep it selectable instead of blank.
        if (selected && !entries.some((entry) => entry.value === selected)) {
            const known = selected === left ? leftJob : rightJob;
            entries.unshift({ value: selected, label: known ? `${jobName(known)} · ${stateMeta(known).label}` : selected });
        }
        return entries;
    };

    const pick = (side: 'left' | 'right', value: string) =>
        onSelect(side === 'left' ? { left: value || undefined, right } : { left, right: value || undefined });
    const swap = () => onSelect({ left: right, right: left });

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Compare jobs"
                description="Two jobs side by side: what ran, how long it took, what it changed, and what actually differs."
                actions={
                    <Button variant="outline" disabled={!left || !right} onClick={swap}>
                        <ArrowLeftRightIcon />Swap sides
                    </Button>
                }
            />

            <div className="flex flex-wrap items-end gap-3">
                <SelectField className="w-72" label="Left job" value={left ?? ''} options={optionsFor(left)} clearLabel="Choose a job" onChange={(value) => pick('left', String(value))} disabled={!ready} />
                <SelectField className="w-72" label="Right job" value={right ?? ''} options={optionsFor(right)} clearLabel="Choose a job" onChange={(value) => pick('right', String(value))} disabled={!ready} />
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
                          ? 'Choose a job on each side, or open a shared link with ?left=<job id>&right=<job id>.'
                          : 'No recent job matches these filters. Try clearing the repository or state filter.'}
                </EmptyState>
            ) : leftQuery.isLoading || rightQuery.isLoading ? (
                <div className="grid gap-3" aria-busy="true">
                    <Skeleton className="h-8 w-64" /><Skeleton className="h-64" />
                </div>
            ) : leftQuery.error || rightQuery.error ? (
                <Notice tone="err" title="Could not load both jobs">
                    {leftQuery.error?.message ?? rightQuery.error?.message}
                    <div className="mt-2 flex gap-2">
                        <Button size="sm" variant="outline" onClick={() => { void leftQuery.refetch(); void rightQuery.refetch(); }}>Retry</Button>
                        <Button size="sm" variant="outline" onClick={() => onSelect({})}>Clear the comparison</Button>
                    </div>
                </Notice>
            ) : leftJob && rightJob ? (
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
                                        <TableHead>
                                            <Link to="/jobs/$jobId" params={{ jobId: leftJob.id }} className="font-medium underline-offset-4 hover:underline">{jobName(leftJob)}</Link>
                                            <p className="text-xs font-normal text-muted-foreground">{leftJob.sourceRef}</p>
                                        </TableHead>
                                        <TableHead>
                                            <Link to="/jobs/$jobId" params={{ jobId: rightJob.id }} className="font-medium underline-offset-4 hover:underline">{jobName(rightJob)}</Link>
                                            <p className="text-xs font-normal text-muted-foreground">{rightJob.sourceRef}</p>
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    <CompareRow label="State" left={<StateCell job={leftJob} />} right={<StateCell job={rightJob} />} />
                                    <CompareRow label="Role" left={<Badge variant="secondary">{ROLE_LABEL[leftJob.role] ?? leftJob.role}</Badge>} right={<Badge variant="secondary">{ROLE_LABEL[rightJob.role] ?? rightJob.role}</Badge>} />
                                    <CompareRow label="Provider / model" left={providerLabel(leftJob) || '—'} right={providerLabel(rightJob) || '—'} />
                                    <CompareRow label="Duration" left={<DurationCell job={leftJob} />} right={<DurationCell job={rightJob} />} />
                                    <CompareRow label="Started" left={<Time iso={leftJob.startedAt} />} right={<Time iso={rightJob.startedAt} />} />
                                    <CompareRow label="Finished" left={<Time iso={leftJob.finishedAt} />} right={<Time iso={rightJob.finishedAt} />} />
                                    <CompareRow label="Changed files" left={<FilesCell job={leftJob} />} right={<FilesCell job={rightJob} />} />
                                    <CompareRow label="Commit" left={<CommitCell job={leftJob} />} right={<CommitCell job={rightJob} />} />
                                    <CompareRow label="Pull request" left={<PullRequestCell job={leftJob} />} right={<PullRequestCell job={rightJob} />} />
                                    <CompareRow label="Failure" left={<FailureCell job={leftJob} />} right={<FailureCell job={rightJob} />} />
                                    <CompareRow label="Result" left={<ResultCell job={leftJob} />} right={<ResultCell job={rightJob} />} />
                                    <CompareRow label="Role notes" left={<NotesCell job={leftJob} />} right={<NotesCell job={rightJob} />} />
                                </TableBody>
                            </Table>
                        </CardContent>
                    </Card>
                </>
            ) : (
                <EmptyState icon={<InboxIcon />} title="One of these jobs could not be found">
                    It may have been removed. Clear the comparison and pick two recent jobs.
                    <div className="mt-2"><Button size="sm" variant="outline" onClick={() => onSelect({})}>Clear the comparison</Button></div>
                </EmptyState>
            )}
        </div>
    );
}
