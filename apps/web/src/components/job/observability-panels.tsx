import { useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    CoinsIcon,
    GanttChartIcon,
    GitBranchIcon,
    GitForkIcon,
    ShieldAlertIcon,
    TriangleAlertIcon,
    WorkflowIcon,
    XIcon,
} from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { useStoredCheckpoints } from '@/components/job/checkpoints';
import type { JobDetail } from '@/components/session/use-job-session';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { duration, relativeTime, stateMeta } from '@/lib/format';
import type { JobEvent } from '@/lib/session';
import {
    addDependencies,
    createBranch,
    enforceCostBreaker,
    fetchAutopsy,
    fetchBranches,
    fetchCostBreaker,
    fetchDependencies,
    fetchTrace,
    removeDependency,
    setCostLimits,
    type CostBreakerStatus,
    type CrossAgentTrace,
    type DependencyGraph,
    type FailureAutopsy,
} from '@/lib/job-observability';
import { cn } from '@/lib/utils';
import { eventLabel } from './event-label';

const BAR_TONE: Record<string, string> = {
    model: 'bg-info',
    tool: 'bg-primary',
    gate: 'bg-warning',
    worker: 'bg-success',
    queue: 'bg-muted-foreground',
    phase: 'bg-muted-foreground/70',
    wait: 'bg-warning',
    retry: 'bg-destructive',
};

const obsKey = (jobId: string, name: string) => ['observability', name, jobId] as const;

/** Parent and sub-agent spans on one clock: one group per run, one bar per model/tool/phase span. */
export function CrossAgentTracePanel({ jobId }: { jobId: string }) {
    const query = useQuery({ queryKey: obsKey(jobId, 'trace'), queryFn: () => fetchTrace(jobId), refetchInterval: 15_000, retry: false });
    if (query.isLoading) return <p className="text-sm text-muted-foreground">Building the trace…</p>;
    if (query.isError) return <Notice tone="err" title="Could not load the trace">{query.error.message}</Notice>;
    const trace = query.data as CrossAgentTrace;
    if (!trace.waterfall.spans.length) return <EmptyState icon={<GanttChartIcon />} title="No spans yet">Model and tool spans from this job and its sub-agents appear here when they run.</EmptyState>;
    const total = Math.max(1, trace.durationMs);
    return (
        <section className="grid gap-3" aria-label="Cross-agent trace">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Trace</h3>
                <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                    {duration(trace.durationMs)} · {trace.agents.length} agent{trace.agents.length === 1 ? '' : 's'} · {trace.waterfall.spans.length} spans
                    {trace.errors ? ` · ${trace.errors} error${trace.errors === 1 ? '' : 's'}` : ''}
                    <DataSourceBadge source="measured" detail="Spans recorded by the runtime for this job and its sub-agents." />
                </p>
            </div>
            {trace.agents.map((agent) => {
                const spans = trace.waterfall.spans.filter((span) => span.lane === agent.jobId).sort((left, right) => left.start - right.start);
                return (
                    <div key={agent.jobId} className="grid gap-1">
                        <div className="flex items-center gap-2 text-xs">
                            <GitForkIcon className={cn('size-3.5', agent.parentJobId ? 'text-muted-foreground' : 'text-primary')} aria-hidden="true" />
                            <Link to="/jobs/$jobId" params={{ jobId: agent.jobId }} className="min-w-0 truncate font-medium hover:underline">{agent.label}</Link>
                            {agent.state ? <Badge variant="outline" className="font-normal">{stateMeta({ state: agent.state }).label}</Badge> : null}
                            <span className="ml-auto text-[10px] text-muted-foreground tabular-nums">{duration(agent.durationMs)}</span>
                        </div>
                        {spans.map((span) => {
                            const left = Math.max(0, ((span.start - trace.start) / total) * 100);
                            const width = Math.max(span.end > span.start ? 0.6 : 0, ((span.end - span.start) / total) * 100);
                            const tone = span.status === 'error' ? 'bg-destructive' : span.status === 'running' ? 'bg-info' : (BAR_TONE[span.kind] ?? 'bg-muted-foreground');
                            return (
                                <div key={span.id} className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-2">
                                    <span className="truncate text-[10px] text-muted-foreground" style={{ paddingLeft: `${Math.min(span.depth, 3) * 6}px` }} title={span.name}>
                                        {span.name}
                                    </span>
                                    <div className="relative h-3 rounded-sm bg-muted/60">
                                        <span
                                            className={cn('absolute top-1/2 h-2 -translate-y-1/2 rounded-[2px]', span.end <= span.start ? 'w-0.5' : '', tone, span.parallel && 'ring-1 ring-background')}
                                            style={{ left: `${left}%`, ...(span.end > span.start ? { width: `${width}%` } : {}) }}
                                            title={`${span.kind} · ${span.name} · ${duration(span.durationMs)}${span.parallel ? ' · parallel' : ''}`}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                );
            })}
            <p className="text-[11px] text-muted-foreground">
                {trace.waterfall.maxConcurrency > 1 ? `Up to ${trace.waterfall.maxConcurrency} spans overlapped. ` : ''}
                {trace.waterfall.retryCount ? `${trace.waterfall.retryCount} retry span${trace.waterfall.retryCount === 1 ? '' : 's'}. ` : ''}
                Hover a bar for its kind and duration.
            </p>
        </section>
    );
}

/** Failure classification with evidence and the similar failures worth reading. */
export function FailureAutopsyPanel({ jobId, state }: { jobId: string; state: string }) {
    const failed = state === 'FAILED' || state === 'TIMED_OUT';
    const query = useQuery({ queryKey: obsKey(jobId, 'autopsy'), queryFn: () => fetchAutopsy(jobId), enabled: failed, retry: false });
    if (!failed) return null;
    if (query.isLoading) return <p className="text-sm text-muted-foreground">Reading the failure…</p>;
    if (query.isError) return <Notice tone="err" title="Could not build the autopsy">{query.error.message}</Notice>;
    const autopsy = query.data as FailureAutopsy;
    return (
        <section className="grid gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5" aria-label="Failure autopsy">
            <div className="flex flex-wrap items-center gap-2">
                <ShieldAlertIcon className="size-4 text-destructive" aria-hidden="true" />
                <h3 className="text-sm font-medium">Autopsy</h3>
                <Badge variant="outline" className="border-destructive/30 bg-destructive/10 text-destructive">{autopsy.label}</Badge>
                <span className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums" title="Classification confidence">
                    {Math.round(autopsy.confidence * 100)}% confident
                    <DataSourceBadge source="estimated" detail="Classified from the failure evidence; not a measurement." />
                </span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-destructive" style={{ width: `${Math.round(autopsy.confidence * 100)}%` }} />
            </div>
            <p className="text-sm">{autopsy.suggestedAction}</p>
            {autopsy.evidence.length ? (
                <ul className="grid gap-0.5 text-xs text-muted-foreground">
                    {autopsy.evidence.map((item) => <li key={item} className="truncate" title={item}>· {item}</li>)}
                </ul>
            ) : null}
            {autopsy.similar.length ? (
                <div className="grid gap-1 border-t pt-1.5">
                    <p className="text-[11px] font-medium text-muted-foreground">Similar past failures</p>
                    {autopsy.similar.map((entry) => (
                        <Link key={entry.jobId} to="/jobs/$jobId" params={{ jobId: entry.jobId }} className="flex min-w-0 items-baseline gap-2 text-xs hover:underline">
                            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{entry.jobId.slice(0, 8)}</span>
                            <span className="min-w-0 flex-1 truncate">{entry.failureMessage ?? entry.failureKind ?? entry.repositoryFullName}</span>
                            <span className="shrink-0 text-[10px] text-muted-foreground">{relativeTime(entry.createdAt)}</span>
                        </Link>
                    ))}
                </div>
            ) : null}
            <p className="text-[11px] text-muted-foreground">{autopsy.retriable ? 'This is retriable once the suggested action is taken.' : 'Do not retry before fixing the cause.'}</p>
        </section>
    );
}

/** Blocked-by and blocks edges, readiness and the critical path. Administrators add or drop an edge in place. */
export function JobDependenciesPanel({ jobId, canWrite }: { jobId: string; canWrite: boolean }) {
    const queryClient = useQueryClient();
    const query = useQuery({ queryKey: obsKey(jobId, 'dependencies'), queryFn: () => fetchDependencies(jobId), refetchInterval: 20_000, retry: false });
    const [blockerId, setBlockerId] = useState('');
    const [busy, setBusy] = useState(false);
    const candidates = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 50 } }), enabled: canWrite, staleTime: 20_000 });
    const options = useMemo(
        () => (candidates.data?.jobs ?? []).filter((job) => job.id !== jobId && job.state !== 'SUCCEEDED' && job.state !== 'CANCELLED' && job.state !== 'TIMED_OUT').map((job) => ({
            value: job.id,
            label: `${job.issueTitle ?? job.sourceRef} · ${job.id.slice(0, 8)}`,
        })),
        [candidates.data, jobId],
    );
    const refresh = () => void queryClient.invalidateQueries({ queryKey: obsKey(jobId, 'dependencies') });
    const add = async () => {
        if (!blockerId) return;
        setBusy(true);
        try {
            await addDependencies(jobId, { blockedBy: [blockerId] });
            setBlockerId('');
            refresh();
            toast.success('Dependency added');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not add the dependency');
        } finally {
            setBusy(false);
        }
    };
    const remove = async (blocker: string) => {
        setBusy(true);
        try {
            await removeDependency(jobId, blocker);
            refresh();
            toast.success('Dependency removed');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not remove the dependency');
        } finally {
            setBusy(false);
        }
    };
    if (query.isLoading) return <p className="text-sm text-muted-foreground">Loading dependencies…</p>;
    if (query.isError) return <Notice tone="err" title="Could not load dependencies">{query.error.message}</Notice>;
    const data = query.data as DependencyGraph;
    const focus = data.focus;
    return (
        <section className="grid gap-2" aria-label="Job dependencies">
            <div className="flex flex-wrap items-center gap-2">
                <WorkflowIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Dependencies</h3>
                {focus ? (
                    <Badge variant="outline" className={focus.ready ? 'border-success/40 text-success' : 'border-warning/40 text-warning'}>
                        {focus.ready ? 'Ready' : 'Waiting'}
                    </Badge>
                ) : null}
            </div>
            {!focus?.blockedBy.length && !focus?.blocks.length ? <p className="text-sm text-muted-foreground">This job has no dependencies.</p> : null}
            {focus?.blockedBy.length ? (
                <div className="grid gap-1">
                    <p className="text-[11px] font-medium text-muted-foreground">Blocked by</p>
                    {focus.blockedBy.map((id) => (
                        <div key={id} className="flex items-center gap-2 text-xs">
                            <span className="min-w-0 flex-1 truncate"><JobLink id={id} /></span>
                            {canWrite ? <Button type="button" size="icon-xs" variant="ghost" disabled={busy} aria-label={`Remove the dependency on ${id}`} onClick={() => void remove(id)}><XIcon /></Button> : null}
                        </div>
                    ))}
                </div>
            ) : null}
            {focus?.blocks.length ? (
                <div className="grid gap-1">
                    <p className="text-[11px] font-medium text-muted-foreground">Blocks</p>
                    {focus.blocks.map((id) => <p key={id} className="truncate text-xs"><JobLink id={id} /></p>)}
                </div>
            ) : null}
            {focus?.missingBlockers.length ? <p className="text-[11px] text-destructive">Unknown blocker{focus.missingBlockers.length === 1 ? '' : 's'}: {focus.missingBlockers.join(', ')}</p> : null}
            {data.graph.cycles.length ? <Notice tone="err" title="Dependency cycle">Fix these edges before work can start: {data.graph.cycles[0].join(' → ')}</Notice> : null}
            {data.graph.criticalPath.length > 1 ? (
                <p className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                    Critical path · {duration(data.graph.criticalPathDurationMs)}:
                    {data.graph.criticalPath.map((id, index) => (
                        <span key={id} className="inline-flex items-center gap-1">
                            {index ? '→' : ''}<JobLink id={id} />
                        </span>
                    ))}
                </p>
            ) : null}
            {canWrite ? (
                <div className="flex items-end gap-2 border-t pt-2">
                    <SelectField small className="min-w-0 flex-1" value={blockerId} options={options} clearLabel="Pick a blocker…" onChange={(value) => setBlockerId(String(value))} />
                    <Button type="button" size="sm" variant="outline" disabled={!blockerId || busy} onClick={() => void add()}>Block on it</Button>
                </div>
            ) : null}
        </section>
    );
}

function JobLink({ id }: { id: string }) {
    return <Link to="/jobs/$jobId" params={{ jobId: id }} className="font-mono text-[11px] hover:underline" title={id}>{id.slice(0, 8)}</Link>;
}

/** Recorded spend against the job and project ceilings, with an inline editor and a deliberate stop. */
export function CostBreakerPanel({ jobId, state, canWrite }: { jobId: string; state: string; canWrite: boolean }) {
    const queryClient = useQueryClient();
    const [busy, setBusy] = useState(false);
    const query = useQuery({ queryKey: obsKey(jobId, 'cost-breaker'), queryFn: () => fetchCostBreaker(jobId), refetchInterval: 30_000, retry: false });
    const status = query.data as CostBreakerStatus | undefined;
    const refresh = () => void queryClient.invalidateQueries({ queryKey: obsKey(jobId, 'cost-breaker') });
    const save = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const number = (key: string): number | null => {
            const value = String(form.get(key) ?? '').trim();
            const parsed = Number(value);
            return value === '' || !Number.isFinite(parsed) || parsed < 0 ? null : parsed;
        };
        setBusy(true);
        try {
            await setCostLimits(jobId, { softUsd: number('softUsd'), hardUsd: number('hardUsd') });
            refresh();
            toast.success('Cost limits saved');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the cost limits');
        } finally {
            setBusy(false);
        }
    };
    const enforce = async () => {
        setBusy(true);
        try {
            const result = await enforceCostBreaker(jobId);
            refresh();
            toast[result.stopped ? 'warning' : 'success'](result.stopped ? 'The hard limit stopped the job' : 'Within the limits');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not enforce the breaker');
        } finally {
            setBusy(false);
        }
    };
    if (query.isLoading) return <p className="text-sm text-muted-foreground">Reading recorded costs…</p>;
    if (query.isError) return <Notice tone="err" title="Could not read the cost breaker">{query.error.message}</Notice>;
    if (!status) return null;
    const finished = state === 'SUCCEEDED' || state === 'FAILED' || state === 'CANCELLED' || state === 'TIMED_OUT';
    return (
        <section className="grid gap-2" aria-label="Cost circuit breaker">
            <div className="flex flex-wrap items-center gap-2">
                <CoinsIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Cost breaker</h3>
                <StatusBadge tone={status.decision.level === 'hard' ? 'err' : status.decision.level === 'soft' ? 'warn' : 'ok'}>
                    {status.decision.level === 'hard' ? 'Hard limit' : status.decision.level === 'soft' ? 'Soft limit' : 'Within limits'}
                </StatusBadge>
                <span className="ml-auto flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                    ${status.spentUsd.toFixed(status.spentUsd < 0.01 ? 4 : 2)} spent
                    <DataSourceBadge source="measured" detail="Spend recorded by the platform for this job." />
                </span>
            </div>
            <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                <span>{status.decision.message}{status.project.budgetUsd !== null ? ` Project: $${status.project.spentUsd.toFixed(2)} of $${status.project.budgetUsd.toFixed(2)} (${status.project.action === 'block' ? 'blocks' : 'notify only'}).` : ' Project budget not reported.'}</span>
                {status.project.budgetUsd === null ? <DataSourceBadge source="unreported" detail="No project budget was configured; this is not a zero budget." /> : null}
            </p>
            {canWrite ? (
                <form key={`${status.jobLimits?.softUsd ?? ''}-${status.jobLimits?.hardUsd ?? ''}`} onSubmit={(event) => void save(event)} className="flex flex-wrap items-end gap-2 border-t pt-2">
                    <label className="grid gap-1 text-[11px] text-muted-foreground">
                        Soft USD
                        <Input name="softUsd" inputMode="decimal" defaultValue={status.jobLimits?.softUsd ?? ''} placeholder="—" className="h-7 w-24 text-xs" aria-label="Soft cost limit in USD" />
                    </label>
                    <label className="grid gap-1 text-[11px] text-muted-foreground">
                        Hard USD
                        <Input name="hardUsd" inputMode="decimal" defaultValue={status.jobLimits?.hardUsd ?? ''} placeholder="—" className="h-7 w-24 text-xs" aria-label="Hard cost limit in USD" />
                    </label>
                    <Button type="submit" size="sm" variant="outline" disabled={busy}>Save limits</Button>
                    {status.decision.level === 'hard' && !finished ? (
                        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void enforce()}>
                            <TriangleAlertIcon />Stop the job
                        </Button>
                    ) : null}
                </form>
            ) : null}
        </section>
    );
}

/** Branch from a recorded event or a checkpoint; the lineage compares each branch's outcome with the source. */
export function BranchPanel({ job, events }: { job: JobDetail; events: readonly JobEvent[] }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { canWrite } = useAuth();
    const [busy, setBusy] = useState('');
    const checkpoints = useStoredCheckpoints(job.id, false);
    const lineage = useQuery({ queryKey: obsKey(job.id, 'branches'), queryFn: () => fetchBranches(job.id), refetchInterval: 30_000, retry: false });
    const terminal = job.state === 'SUCCEEDED' || job.state === 'FAILED' || job.state === 'CANCELLED' || job.state === 'TIMED_OUT';
    const recent = useMemo(() => [...events].filter((event) => !/delta/.test(event.type)).slice(-12).reverse(), [events]);
    const branch = async (input: { eventSeq?: number; checkpointId?: string }) => {
        const key = input.checkpointId ?? `event-${input.eventSeq}`;
        setBusy(key);
        try {
            const result = await createBranch(job.id, input);
            toast.success(result.created ? 'Branch queued' : 'That branch already exists');
            void queryClient.invalidateQueries({ queryKey: obsKey(job.id, 'branches') });
            void navigate({ to: '/jobs/$jobId', params: { jobId: result.job.id } });
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not branch the job');
        } finally {
            setBusy('');
        }
    };
    const verdictTone = (verdict: string) => (verdict === 'improved' ? 'border-success/40 text-success' : verdict === 'regressed' ? 'border-destructive/40 text-destructive' : 'border-warning/40 text-warning');
    return (
        <section className="grid gap-2" aria-label="Branches and lineage">
            <div className="flex flex-wrap items-center gap-2">
                <GitBranchIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Branches</h3>
                {lineage.data ? <span className="text-[11px] text-muted-foreground">{lineage.data.branches.length} branch{lineage.data.branches.length === 1 ? '' : 'es'} from this run</span> : null}
            </div>
            {!terminal ? <p className="text-[11px] text-muted-foreground">A finished run can be branched from an event or checkpoint.</p> : canWrite ? (
                <details className="rounded-md border px-2 py-1.5 text-sm">
                    <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Branch from a step</summary>
                    <div className="mt-1 grid gap-1">
                        {recent.map((event) => (
                            <div key={`${event.seq}-${event.type}`} className="flex items-center gap-2 text-xs">
                                <span className="w-10 shrink-0 text-right font-mono text-[10px] text-muted-foreground">#{event.seq}</span>
                                <span className="min-w-0 flex-1 truncate" title={event.type}>{eventLabel(event.type, event.level)}</span>
                                <Button type="button" size="xs" variant="ghost" disabled={Boolean(busy)} onClick={() => void branch({ eventSeq: event.seq })}>Branch here</Button>
                            </div>
                        ))}
                        {(checkpoints.data?.checkpoints ?? []).slice(-6).map((checkpoint) => (
                            <div key={checkpoint.id} className="flex items-center gap-2 text-xs">
                                <span className="w-10 shrink-0 text-right font-mono text-[10px] text-muted-foreground">step {checkpoint.step}</span>
                                <span className="min-w-0 flex-1 truncate">{checkpoint.summary ?? 'Checkpoint'}</span>
                                <Button type="button" size="xs" variant="ghost" disabled={Boolean(busy)} onClick={() => void branch({ checkpointId: checkpoint.id })}>Branch here</Button>
                            </div>
                        ))}
                        {!recent.length && !(checkpoints.data?.checkpoints ?? []).length ? <p className="text-xs text-muted-foreground">No events or checkpoints to branch from yet.</p> : null}
                    </div>
                </details>
            ) : null}
            {lineage.isError ? <Notice tone="err" title="Could not load branches">{lineage.error.message}</Notice> : null}
            {lineage.data?.branches.length ? (
                <ol className="grid gap-1">
                    {lineage.data.branches.map((entry) => (
                        <li key={entry.jobId} className="rounded-md border px-2 py-1.5 text-xs">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <Link to="/jobs/$jobId" params={{ jobId: entry.jobId }} className="min-w-0 flex-1 truncate font-medium hover:underline">
                                    {entry.jobId.slice(0, 8)} · {stateMeta({ state: entry.state }).label}
                                </Link>
                                <Badge variant="outline" className={verdictTone(entry.comparison.verdict)}>{entry.comparison.verdict}</Badge>
                                <span className="text-[10px] text-muted-foreground tabular-nums">{entry.durationMs === null ? '' : duration(entry.durationMs)}</span>
                            </div>
                            {entry.comparison.changes.length ? <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={entry.comparison.changes.join(' ')}>{entry.comparison.changes[0]}</p> : null}
                        </li>
                    ))}
                </ol>
            ) : null}
        </section>
    );
}
