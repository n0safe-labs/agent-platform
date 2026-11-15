import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
    BookmarkPlusIcon,
    BoxIcon,
    CheckIcon,
    ChevronLeftIcon,
    ChevronRightIcon,
    CopyIcon,
    DownloadIcon,
    GitCompareIcon,
    ListTreeIcon,
    PauseIcon,
    PlayIcon,
    RotateCcwIcon,
    TerminalIcon,
    Trash2Icon,
} from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { ScrollArea } from '@n0safe-labs/ui/components/shadcn/scroll-area';
import { EmptyState, Notice, PageHeader, SelectField, Stat, StatusBadge, toast } from '@/components/app/kit';
import { PageError, PageLoading } from '@/components/app/states';
import { RelTime } from '@/components/session/rel-time';
import { apiBaseUrl, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { stateMeta } from '@/lib/format';
import { checkpointStateSummary } from '@/lib/hitl';
import type { JobEvent } from '@/lib/session';
import {
    SPEEDS,
    buildReproBundle,
    buildSnapshot,
    checkpointEventIndex,
    clampIndex,
    diffBetween,
    parseAnnotations,
    playbackDelay,
    replayInstructions,
    serializeAnnotations,
    stepIndex,
    type Annotation,
    type CheckpointLike,
    type DiffRow,
    type ReproJob,
    type RunSnapshot,
    type SnapshotDiff,
    type Speed,
} from '@/lib/time-travel';
import { cn } from '@/lib/utils';

const ANNOTATION_PREFIX = 'time-travel:annotations:';

const readAnnotations = (jobId: string): Annotation[] => {
    if (!jobId) return [];
    try {
        return parseAnnotations(window.localStorage.getItem(`${ANNOTATION_PREFIX}${jobId}`));
    } catch {
        return [];
    }
};

const bundleNameFor = (jobId: string) => `time-travel-${jobId.slice(0, 8)}.repro.json`;

const levelTone = (level: JobEvent['level']): 'ok' | 'err' | 'warn' | 'info' | 'plain' => (level === 'error' ? 'err' : level === 'warn' ? 'warn' : level === 'debug' ? 'plain' : 'info');
const kitTone = (tone: string): 'ok' | 'err' | 'warn' | 'info' | 'plain' => (tone === 'accent' || tone === 'plain' ? 'info' : tone === 'ok' || tone === 'err' || tone === 'warn' ? tone : 'info');

function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        } catch {
            toast.error('Clipboard blocked; select the block and copy it manually.');
        }
    };
    return (
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? 'Copied' : label}
        </Button>
    );
}

function EventTimeline({ events, cursor, onSelect }: { events: JobEvent[]; cursor: number; onSelect: (index: number) => void }) {
    if (!events.length) return <EmptyState icon={<TerminalIcon />} title="No events">This job has no stored events, so there is nothing to step through.</EmptyState>;
    return (
        <ScrollArea className="h-80 rounded-md border">
            <ol className="divide-y">
                {events.map((event, index) => (
                    <li key={event.id}>
                        <button
                            type="button"
                            aria-current={index === cursor ? 'step' : undefined}
                            onClick={() => onSelect(index)}
                            className={cn(
                                'flex w-full items-start gap-2 px-2 py-1.5 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring',
                                index === cursor && 'bg-muted',
                            )}
                        >
                            <span className="w-10 shrink-0 text-right font-mono text-[10px] tabular-nums text-muted-foreground">{index + 1}</span>
                            <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', levelTone(event.level) === 'err' ? 'bg-destructive' : levelTone(event.level) === 'warn' ? 'bg-warning' : 'bg-info')} aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-mono text-xs">{event.type}</span>
                                {event.message ? <span className="block truncate text-xs text-muted-foreground">{event.message}</span> : null}
                            </span>
                            <span className="shrink-0 text-right">
                                <span className="block font-mono text-[10px] text-muted-foreground">seq {event.seq}</span>
                                <RelTime iso={event.createdAt} className="block text-[10px] text-muted-foreground" />
                            </span>
                        </button>
                    </li>
                ))}
            </ol>
        </ScrollArea>
    );
}

function EventDetail({ event, index }: { event: JobEvent | undefined; index: number }) {
    if (!event) return <Notice tone="plain" title="No step selected">Step through the timeline to inspect one event.</Notice>;
    return (
        <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono">step {index + 1}</Badge>
                <code className="text-xs">{event.type}</code>
                <StatusBadge tone={levelTone(event.level)}>{event.level}</StatusBadge>
                <span className="font-mono text-[11px] text-muted-foreground">seq {event.seq} · {event.createdAt}</span>
            </div>
            {event.message ? <p className="text-sm">{event.message}</p> : <p className="text-sm text-muted-foreground">No message on this event.</p>}
            {event.payload ? (
                <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-relaxed">{JSON.stringify(event.payload, null, 2)}</pre>
            ) : <p className="text-xs text-muted-foreground">No payload.</p>}
        </div>
    );
}

const CHANGE_META = {
    added: { label: 'added', className: 'border-transparent bg-success/15 text-success' },
    removed: { label: 'removed', className: 'border-transparent bg-destructive/15 text-destructive' },
    changed: { label: 'changed', className: 'border-transparent bg-warning/15 text-warning' },
} as const;

function DiffRows({ rows }: { rows: DiffRow[] }) {
    if (!rows.length) return <p className="text-xs text-muted-foreground">No changes in this category.</p>;
    return (
        <ol className="grid gap-1">
            {rows.map((row) => (
                <li key={row.key} className="rounded-md border bg-card px-2 py-1.5 text-xs">
                    <div className="flex items-center gap-2">
                        <Badge variant="outline" className={cn('shrink-0 text-[10px]', CHANGE_META[row.change].className)}>{CHANGE_META[row.change].label}</Badge>
                        <span className="min-w-0 flex-1 truncate font-medium">{row.label}</span>
                    </div>
                    <p className="mt-1 break-words font-mono text-[10px] text-muted-foreground">
                        {row.before !== null ? row.before : 'nothing'}
                        {' → '}
                        {row.after !== null ? row.after : 'nothing'}
                    </p>
                </li>
            ))}
        </ol>
    );
}

const CATEGORIES: Array<{ key: keyof SnapshotDiff['counts']; label: string; hint: string }> = [
    { key: 'files', label: 'Files', hint: 'Changed-file metadata from publication.changes; no file contents.' },
    { key: 'tools', label: 'Tool calls', hint: 'Name, status and the start of the input/output stored on the event.' },
    { key: 'state', label: 'State', hint: 'Job state transitions recorded by the controller.' },
    { key: 'decisions', label: 'Decisions', hint: 'Questions, answers, denials and pauses recorded as events.' },
];

function DiffPanel({ diff, from, to, events }: { diff: SnapshotDiff; from: number; to: number; events: JobEvent[] }) {
    const total = diff.counts.files + diff.counts.tools + diff.counts.state + diff.counts.decisions;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><GitCompareIcon />Diff between two steps</CardTitle>
                <CardDescription>
                    Comparing step {events.length ? from + 1 : 0} ({events[from]?.type ?? '—'}) with step {events.length ? to + 1 : 0} ({events[to]?.type ?? '—'}). Categories come from event metadata only.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                {!events.length ? <Notice tone="plain" title="Nothing to compare">Load a job with events first.</Notice> : total === 0 ? (
                    <Notice tone="ok" title="No difference">Files, tool calls, state and decisions are identical at these two steps.</Notice>
                ) : (
                    <div className="grid gap-3 md:grid-cols-2">
                        {CATEGORIES.map((category) => (
                            <section key={category.key} className="grid gap-1" aria-label={`${category.label} diff`}>
                                <div className="flex items-baseline justify-between gap-2">
                                    <h3 className="text-sm font-medium">{category.label}</h3>
                                    <span className="text-[11px] tabular-nums text-muted-foreground">{diff.counts[category.key]}</span>
                                </div>
                                <p className="text-[11px] text-muted-foreground">{category.hint}</p>
                                <DiffRows rows={diff[category.key]} />
                            </section>
                        ))}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

function CheckpointsPanel({ checkpoints, events, loading, error, onJump }: { checkpoints: Array<CheckpointLike & { id: string }>; events: JobEvent[]; loading: boolean; error: Error | null; onJump: (index: number) => void }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><ListTreeIcon />Checkpoints</CardTitle>
                <CardDescription>Metadata snapshots from agentJobs.checkpoints. The worker does not write or restore file state in this build.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <Notice tone="warn" title="Metadata only: no workspace restore">
                    A checkpoint stores ids, hashes and counters, not file contents. This worker cannot rewind files from a checkpoint, and replay starts a new job from the task and policy. Nothing on this page restores code.
                </Notice>
                {loading ? <p className="text-sm text-muted-foreground">Loading checkpoints…</p> : error ? <Notice tone="err" title="Could not load checkpoints">{error.message}</Notice> : !checkpoints.length ? (
                    <EmptyState icon={<ListTreeIcon />} title="No checkpoints recorded">This job has no checkpoint metadata. Replay is still available from the task and policy.</EmptyState>
                ) : (
                    <ol className="grid gap-1">
                        {checkpoints.map((checkpoint) => {
                            const index = checkpointEventIndex(checkpoint, events);
                            return (
                                <li key={checkpoint.id} className="flex items-start gap-2 rounded-md border bg-card px-2 py-1.5 text-sm">
                                    <Badge variant="outline" className="shrink-0 font-mono text-[11px]">step {checkpoint.step}</Badge>
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-xs text-muted-foreground">{checkpointStateSummary(checkpoint.state)}</span>
                                        <RelTime iso={checkpoint.createdAt} className="text-[10px] text-muted-foreground" />
                                    </span>
                                    <Badge variant="outline" className="shrink-0 text-[10px]">not restorable</Badge>
                                    <Button type="button" size="xs" variant="ghost" disabled={index === null} onClick={() => index !== null && onJump(index)} aria-label={`Jump to the event near checkpoint step ${checkpoint.step}`}>Jump</Button>
                                </li>
                            );
                        })}
                    </ol>
                )}
            </CardContent>
        </Card>
    );
}

function WorkspacePanel({ job, snapshot }: { job: Pick<ReproJob, 'baseSha' | 'baseRef' | 'branchName' | 'repositoryFullName'>; snapshot: RunSnapshot }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><BoxIcon />Workspace snapshot</CardTitle>
                <CardDescription>What this build knows about the checkout at the selected step.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
                    <dt className="text-muted-foreground">Repository</dt><dd className="font-mono text-xs">{job.repositoryFullName}</dd>
                    <dt className="text-muted-foreground">Base</dt><dd className="font-mono text-xs">{job.baseRef ?? '—'} @ {job.baseSha ?? '—'}</dd>
                    <dt className="text-muted-foreground">Branch</dt><dd className="font-mono text-xs">{job.branchName ?? '—'}</dd>
                    <dt className="text-muted-foreground">Changed-file metadata</dt><dd>{snapshot.files.length} file(s) observed in events, not a snapshot</dd>
                </dl>
                <EmptyState icon={<BoxIcon />} title="No snapshot contents are stored">
                    This build does not capture workspace files at a step and the API has no snapshot to download. The repro bundle contains event metadata and changed paths, never invented file contents.
                </EmptyState>
            </CardContent>
        </Card>
    );
}

function ReproPanel({ bundle, jobId, eventsCount, lastSeq, truncated }: { bundle: ReturnType<typeof buildReproBundle> | null; jobId: string; eventsCount: number; lastSeq: number; truncated: boolean }) {
    const name = bundleNameFor(jobId);
    const download = () => {
        if (!bundle) return;
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        URL.revokeObjectURL(url);
        toast.success('Repro bundle exported');
    };
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><DownloadIcon />Repro package</CardTitle>
                <CardDescription>Task, policy snapshot, loaded events, selected step artifacts and local bookmarks as one JSON bundle.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="grid grid-cols-3 gap-2">
                    <Stat label="Events" value={eventsCount} />
                    <Stat label="Server seq" value={lastSeq || '—'} />
                    <Stat label="Checkpoints" value={bundle?.checkpoints.length ?? 0} />
                </div>
                {truncated ? <Notice tone="warn" title="Tail-only export">The page loaded the newest events. The bundle says which sequences are missing instead of pretending the history is complete.</Notice> : null}
                <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" onClick={download} disabled={!bundle}><DownloadIcon />Download {name}</Button>
                    <span className="text-xs text-muted-foreground">No file contents, tokens or secrets are added.</span>
                </div>
                <p className="text-xs text-muted-foreground">Includes: task, matched repository policy (when configured), events, the two selected events, per-step snapshots, their diff, checkpoint metadata and bookmarks.</p>
            </CardContent>
        </Card>
    );
}

function ReplayPanel({ jobId, capabilities, loading }: { jobId: string; capabilities: { checkpoints?: boolean; deterministicClock?: boolean } | undefined; loading: boolean }) {
    const script = replayInstructions({
        jobId,
        bundleName: bundleNameFor(jobId),
        apiBaseUrl,
        checkpointsSupported: capabilities?.checkpoints === true,
        deterministicClock: capabilities?.deterministicClock === true,
    });
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><RotateCcwIcon />Deterministic replay instructions</CardTitle>
                <CardDescription>What to run elsewhere, and what this build genuinely cannot do.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <Notice tone="warn" title="No cassette or checkpoint restore in this build">
                    The runtime reports {loading ? 'its capabilities…' : capabilities?.deterministicClock ? 'a deterministic clock' : 'no deterministic clock'} and {loading ? 'checkpoints…' : capabilities?.checkpoints ? 'checkpoints (metadata only)' : 'no checkpoint restore'}. The env names below are the contract a local harness must implement; the worker does not read them. The HTTP call starts a new job with the same task and policy.
                </Notice>
                <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-[11px] leading-relaxed">{script}</pre>
                <div className="flex flex-wrap gap-2">
                    <CopyButton value={script} label="Copy instructions" />
                    <Button type="button" size="sm" variant="outline" asChild><Link to="/jobs/$jobId" params={{ jobId }}>Open the job page</Link></Button>
                </div>
            </CardContent>
        </Card>
    );
}

function AnnotationsPanel({ annotations, cursor, event, onAdd, onRemove, onJump }: { annotations: Annotation[]; cursor: number; event: JobEvent | undefined; onAdd: (note: string) => void; onRemove: (id: string) => void; onJump: (index: number) => void }) {
    const [note, setNote] = useState('');
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><BookmarkPlusIcon />Bookmarks</CardTitle>
                <CardDescription>Stored in this browser only, per job. They are exported with the repro bundle.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <label className="grid min-w-48 flex-1 gap-1 text-xs">
                        <span className="text-muted-foreground">Note for step {event ? cursor + 1 : '—'} ({event?.type ?? 'no event'})</span>
                        <Input value={note} maxLength={200} placeholder="What to check here…" onChange={(input) => setNote(input.target.value)} />
                    </label>
                    <Button type="button" size="sm" disabled={!event} onClick={() => { onAdd(note); setNote(''); }}><BookmarkPlusIcon />Bookmark</Button>
                </div>
                {!annotations.length ? <p className="text-sm text-muted-foreground">No bookmarks for this job yet.</p> : (
                    <ol className="grid gap-1">
                        {[...annotations].sort((a, b) => a.index - b.index).map((entry) => (
                            <li key={entry.id} className="flex items-center gap-2 rounded-md border bg-card px-2 py-1.5 text-sm">
                                <Badge variant="outline" className="shrink-0 font-mono text-[10px]">#{entry.index + 1}</Badge>
                                <button type="button" className="min-w-0 flex-1 truncate text-left text-xs hover:underline" onClick={() => onJump(entry.index)} title={entry.label}>
                                    {entry.note || entry.label}
                                </button>
                                <span className="shrink-0 text-[10px] text-muted-foreground">{entry.eventId}</span>
                                <Button type="button" size="icon-xs" variant="ghost" onClick={() => onRemove(entry.id)} aria-label={`Remove bookmark ${entry.label}`}><Trash2Icon /></Button>
                            </li>
                        ))}
                    </ol>
                )}
            </CardContent>
        </Card>
    );
}

export function TimeTravelPage({ initialJobId }: { initialJobId?: string }) {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember, isLoading: authLoading } = useAuth();
    const ready = mounted && isMember;

    const jobsQuery = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), enabled: ready, refetchInterval: 60_000 });
    const [jobId, setJobId] = useState('');
    useEffect(() => {
        if (jobId) return;
        const first = initialJobId ?? jobsQuery.data?.jobs[0]?.id;
        if (first) setJobId(first);
    }, [jobId, initialJobId, jobsQuery.data]);

    const jobQuery = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId } }), enabled: ready && Boolean(jobId), refetchInterval: 30_000 });
    const eventsQuery = useQuery({ ...orpc.agentJobs.events.queryOptions({ input: { jobId, limit: 500, tail: true } }), enabled: ready && Boolean(jobId), refetchInterval: 30_000 });
    const checkpointsQuery = useQuery({ ...orpc.agentJobs.checkpoints.queryOptions({ input: { jobId } }), enabled: ready && Boolean(jobId), refetchInterval: 30_000 });
    const configsQuery = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: ready, staleTime: 60_000 });
    const capabilitiesQuery = useQuery({ ...orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }), enabled: ready, staleTime: 60_000 });

    const events = eventsQuery.data?.events ?? [];
    const lastSeq = eventsQuery.data?.lastSeq ?? 0;
    const lastIndex = Math.max(0, events.length - 1);
    const [cursor, setCursor] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState<Speed>(1);
    const [from, setFrom] = useState<number | null>(null);
    const [to, setTo] = useState<number | null>(null);
    const [annotations, setAnnotations] = useState<Annotation[]>([]);

    const at = clampIndex(cursor, events.length);
    const fromIndex = clampIndex(from ?? 0, events.length);
    const toIndex = clampIndex(to ?? lastIndex, events.length);
    const event = events[at];
    const job = jobQuery.data?.job;

    useEffect(() => {
        setCursor(0);
        setPlaying(false);
        setFrom(null);
        setTo(null);
    }, [jobId]);

    useEffect(() => {
        setAnnotations(readAnnotations(jobId));
    }, [jobId, mounted]);

    useEffect(() => {
        setCursor((current) => clampIndex(current, events.length));
        setFrom((current) => (current === null ? null : clampIndex(current, events.length)));
        setTo((current) => (current === null ? null : clampIndex(current, events.length)));
    }, [events.length]);

    useEffect(() => {
        if (!playing || events.length < 2) return;
        const timer = window.setInterval(() => setCursor((current) => stepIndex(current, events.length, 1)), playbackDelay(speed));
        return () => window.clearInterval(timer);
    }, [playing, speed, events.length]);

    useEffect(() => {
        if (playing && events.length > 0 && at >= lastIndex) setPlaying(false);
    }, [playing, at, lastIndex, events.length]);

    const snapshot = useMemo(() => buildSnapshot(events, at), [events, at]);
    const diff = useMemo(() => diffBetween(events, fromIndex, toIndex), [events, fromIndex, toIndex]);
    const checkpoints = checkpointsQuery.data?.checkpoints ?? [];
    const policy = useMemo(() => {
        if (!job) return null;
        return configsQuery.data?.repositories.find((config) => config.sourcePlugin === job.sourcePlugin && (config.repositoryFullName === job.sourceScope || config.repositoryFullName === job.repositoryFullName)) ?? null;
    }, [configsQuery.data, job]);

    const persist = (next: Annotation[]) => {
        setAnnotations(next);
        try {
            window.localStorage.setItem(`${ANNOTATION_PREFIX}${jobId}`, serializeAnnotations(next));
        } catch {
            toast.error('Bookmarks could not be saved in this browser.');
        }
    };

    const addAnnotation = (note: string) => {
        if (!event) return;
        const entry: Annotation = {
            id: globalThis.crypto?.randomUUID?.() ?? `a-${Date.now()}`,
            index: at,
            eventId: event.id,
            label: `#${at + 1} ${event.type}`,
            note: note.trim(),
            createdAt: new Date().toISOString(),
        };
        persist([...annotations, entry]);
    };

    const removeAnnotation = (id: string) => persist(annotations.filter((entry) => entry.id !== id));

    const bundle = useMemo(() => {
        if (!job) return null;
        return buildReproBundle({
            job: job as ReproJob,
            policy,
            events,
            lastSeq,
            checkpoints,
            annotations,
            from: fromIndex,
            to: toIndex,
        });
    // The bundle changes only when its real inputs change; moving the cursor alone does not alter it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job, policy, events, lastSeq, checkpoints, annotations, fromIndex, toIndex]);

    if (!mounted || authLoading || (isMember && jobsQuery.isLoading && !jobId)) return <PageLoading rows={4} />;
    if (!isMember) return <Notice tone="warn" title="Members only">Sign in with a member account to inspect runs.</Notice>;

    const jump = (index: number) => {
        setPlaying(false);
        setCursor(clampIndex(index, events.length));
    };

    return (
        <div>
            <PageHeader
                title="Time travel"
                description="Step through a run's stored events, compare two steps, inspect checkpoint metadata, and export a repro bundle. Metadata only: this page never invents files or claims a restore it cannot do."
                actions={<Button variant="outline" asChild><Link to="/">All jobs</Link></Button>}
            />

            <div className="grid gap-4">
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Job</CardTitle>
                        <CardDescription>The event history is read from agentJobs.events; no separate trace store is involved.</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3">
                        <SelectField
                            label="Run to inspect"
                            value={jobId}
                            onChange={(value) => value && setJobId(value)}
                            placeholder="Choose a job…"
                            options={(jobsQuery.data?.jobs ?? []).map((entry) => ({ value: entry.id, label: `${entry.sourceRef} · ${entry.repositoryFullName} · ${entry.state.toLowerCase().replace(/_/g, ' ')}` }))}
                            hint={jobsQuery.isLoading ? 'Loading recent jobs…' : 'Newest 100 jobs across repositories.'}
                        />
                        {jobsQuery.isError ? <Notice tone="err" title="Could not load jobs">{jobsQuery.error.message}</Notice> : null}
                        {jobQuery.isError ? <PageError title="Could not load this job" error={jobQuery.error} onRetry={() => void jobQuery.refetch()} /> : null}
                        {job ? (
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                                <StatusBadge tone={kitTone(stateMeta(job).tone)}>{stateMeta(job).label}</StatusBadge>
                                <span className="text-muted-foreground">{job.repositoryFullName} · {job.sourceRef}</span>
                                <span className="text-xs text-muted-foreground">{job.agentProvider ?? '—'} / {job.agentModel ?? '—'}</span>
                            </div>
                        ) : null}
                    </CardContent>
                </Card>

                {eventsQuery.isError ? <Notice tone="err" title="Could not load events">{eventsQuery.error.message}</Notice> : null}

                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Event timeline</CardTitle>
                        <CardDescription>Playback is a client timer over already-loaded events. A slower server has no effect; a new event may extend the list while you step.</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <Button type="button" size="icon-sm" variant="outline" onClick={() => jump(at - 1)} disabled={!events.length || at <= 0} aria-label="Previous step"><ChevronLeftIcon /></Button>
                            <Button type="button" size="sm" variant={playing ? 'default' : 'outline'} onClick={() => { if (!playing && at >= lastIndex) setCursor(0); setPlaying((value) => !value); }} disabled={events.length < 2} aria-label={playing ? 'Pause' : 'Play'}>
                                {playing ? <PauseIcon /> : <PlayIcon />}{playing ? 'Pause' : 'Play'}
                            </Button>
                            <Button type="button" size="icon-sm" variant="outline" onClick={() => jump(at + 1)} disabled={!events.length || at >= lastIndex} aria-label="Next step"><ChevronRightIcon /></Button>
                            <span className="font-mono text-xs tabular-nums text-muted-foreground">{events.length ? `${at + 1}/${events.length}` : '0/0'} · seq {event?.seq ?? '—'}</span>
                            <label className="flex items-center gap-1 text-xs text-muted-foreground">
                                Speed
                                <select className="h-7 rounded-md border bg-background px-1 text-xs" value={speed} onChange={(input) => setSpeed(Number(input.target.value) as Speed)} aria-label="Playback speed">
                                    {SPEEDS.map((value) => <option key={value} value={value}>{value}×</option>)}
                                </select>
                            </label>
                            <span className="flex-1" />
                            <Button type="button" size="sm" variant="outline" onClick={() => setFrom(at)} disabled={!events.length}>Set A at {events.length ? at + 1 : '—'}</Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => setTo(at)} disabled={!events.length}>Set B at {events.length ? at + 1 : '—'}</Button>
                        </div>
                        <EventTimeline events={events} cursor={at} onSelect={jump} />
                        <EventDetail event={event} index={at} />
                    </CardContent>
                </Card>

                <DiffPanel diff={diff} from={fromIndex} to={toIndex} events={events} />

                <div className="grid gap-4 lg:grid-cols-2">
                    <CheckpointsPanel
                        checkpoints={checkpoints}
                        events={events}
                        loading={checkpointsQuery.isLoading}
                        error={checkpointsQuery.error}
                        onJump={jump}
                    />
                    {job ? <WorkspacePanel job={job} snapshot={snapshot} /> : <Card><CardContent className="pt-6 text-sm text-muted-foreground">Choose a job to see its workspace metadata.</CardContent></Card>}
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                    <ReproPanel bundle={bundle} jobId={jobId} eventsCount={events.length} lastSeq={lastSeq} truncated={bundle?.eventsMeta.truncated ?? false} />
                    {jobId ? <ReplayPanel jobId={jobId} capabilities={capabilitiesQuery.data} loading={capabilitiesQuery.isLoading} /> : null}
                </div>

                <AnnotationsPanel
                    annotations={annotations}
                    cursor={at}
                    event={event}
                    onAdd={addAnnotation}
                    onRemove={removeAnnotation}
                    onJump={jump}
                />
            </div>
        </div>
    );
}
