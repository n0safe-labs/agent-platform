import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ActivityIcon, ArrowUpRightIcon, CheckIcon, CoinsIcon, GitCompareIcon, TriangleAlertIcon, WrenchIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, ListSkeleton, Notice, SelectField, Stat, StatusBadge, type Tone } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { FAILURE_LABEL, STATE_META, duration, relativeTime, stateMeta } from '@/lib/format';
import {
    buildRunMap,
    clusterFailures,
    costPerSuccess,
    forecastCosts,
    formatPercent,
    formatUsd,
    jobsSince,
    scoreJobs,
    type ActiveRun,
    type ObservabilityJob,
} from '@/lib/observability';
import { CostAnomalyPanel, EvaluationPanel, ExperimentPanel, ToolAndTracePanel } from './panels';
import { Section } from './section';

/** One interval for the whole live map; the queries keep their own safety refetch. */
function useNow(intervalMs = 1000): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = window.setInterval(() => setNow(Date.now()), intervalMs);
        return () => window.clearInterval(id);
    }, [intervalMs]);
    return now;
}

const external = 'inline-flex items-center gap-1 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';
const jobLink = 'hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

const refOf = (job: ObservabilityJob): string => job.sourceRef || `${job.repositoryFullName}#${job.issueNumber ?? '—'}`;
const modelOf = (job: ObservabilityJob): string => [job.agentProvider, job.agentModel].filter(Boolean).join(' · ') || '—';
const failureOf = (kind: string | null | undefined): string => (kind ? FAILURE_LABEL[kind] ?? kind : '—');
const toneForState = (state: string): Tone => {
    const tone = stateMeta({ state }).tone;
    return tone === 'accent' ? 'info' : tone;
};

export function ObservabilityDashboard({ enabled, active }: { enabled: boolean; active: ActiveRun[] }) {
    const now = useNow();
    const recent = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), enabled, refetchInterval: 30_000 });
    const failed = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { state: 'FAILED', limit: 100 } }), enabled, refetchInterval: 60_000 });
    const timedOut = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { state: 'TIMED_OUT', limit: 100 } }), enabled, refetchInterval: 60_000 });
    const costs = useQuery({ ...orpc.costs.overview.queryOptions({ input: { period: 'month' } }), enabled, refetchInterval: 60_000 });

    const jobs = (recent.data?.jobs ?? []) as ObservabilityJob[];
    const score = scoreJobs(jobs);
    const monthJobs = jobsSince(jobs, costs.data?.since);
    const monthScore = scoreJobs(monthJobs);
    const perSuccess = costPerSuccess(costs.data?.totals.costUsd, monthScore.succeeded);
    const clusters = clusterFailures([...(failed.data?.jobs ?? []), ...(timedOut.data?.jobs ?? [])] as ObservabilityJob[]);
    const forecast = costs.data ? forecastCosts(costs.data, new Date(now)) : null;
    const runs = buildRunMap(active, jobs, now);

    return (
        <div className="grid gap-8">
            <Section
                id="obs-scorecards"
                title="Run scorecards"
                description={`The newest ${jobs.length || '—'} jobs. Rates count finished runs; duration is over finished runs that reported one.`}
            >
                {recent.isLoading ? <ListSkeleton rows={2} /> : recent.isError ? (
                    <Notice tone="err" title="Could not load recent jobs">{recent.error.message}</Notice>
                ) : (
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <Stat label={`Success rate · ${score.finished} finished`} value={formatPercent(score.successRate, 1)} tone={score.successRate >= 0.8 ? 'ok' : score.successRate >= 0.5 ? 'warn' : 'err'} />
                        <Stat label="Failure rate" value={formatPercent(score.failureRate, 1)} tone={score.failureRate === 0 ? 'ok' : score.failureRate < 0.2 ? 'warn' : 'err'} />
                        <Stat label={`Median duration · ${score.durationSamples} samples`} value={duration(score.medianDurationMs)} />
                        <Stat label="Average duration" value={duration(score.averageDurationMs)} />
                        <Stat label="Active · queued" value={`${score.active} · ${score.queued}`} tone={score.active > 0 ? 'info' : 'plain'} />
                        <Stat label="Cost per success · month ≈" value={formatUsd(perSuccess, costs.data?.currency)} />
                    </div>
                )}
                <p className="text-xs text-muted-foreground">
                    Cost per success divides month-to-date spend by the successes created this month in the same recent window. It is an approximation, not a per-job bill.
                </p>
            </Section>

            <Section
                id="obs-run-map"
                title="Live run map"
                description="Every active job, grouped by project and state. Elapsed time ticks; model and sub-agent counts come from the newest jobs the dashboard already loads."
                action={<Badge variant="outline">{runs.reduce((sum, group) => sum + group.count, 0)} running</Badge>}
            >
                {!active.length ? (
                    <EmptyState icon={<ActivityIcon />} title="Nothing running">When agents are working, each one appears here with its runtime, model, elapsed time and links.</EmptyState>
                ) : (
                    <div className="grid gap-5">
                        {runs.map((group) => (
                            <div key={group.project} className="grid gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <h3 className="font-medium">{group.project || 'No project'}</h3>
                                    <Badge variant="secondary">{group.count}</Badge>
                                </div>
                                {group.states.map((stateGroup) => (
                                    <div key={stateGroup.state} className="grid gap-2">
                                        <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                            {STATE_META[stateGroup.state]?.label ?? stateGroup.state} ({stateGroup.runs.length})
                                        </h4>
                                        <div className="grid gap-2 lg:grid-cols-2">
                                            {stateGroup.runs.map((run) => (
                                                <Card key={run.jobId} className="transition-colors focus-within:ring-2 focus-within:ring-ring">
                                                    <CardHeader className="pb-2">
                                                        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                                            <Link to="/jobs/$jobId" params={{ jobId: run.jobId }} className={jobLink}>{run.ref}</Link>
                                                            <StatusBadge tone={toneForState(run.state)} pulse={Boolean(STATE_META[run.state]?.live)}>{stateMeta({ state: run.state }).label}</StatusBadge>
                                                            <span className="text-xs font-normal text-muted-foreground">Runtime {run.provider ?? '—'}{run.model ? ` · model ${run.model}` : ''}</span>
                                                        </CardTitle>
                                                        <CardDescription className="break-words">{run.title}</CardDescription>
                                                    </CardHeader>
                                                    <CardContent className="grid gap-2 text-xs text-muted-foreground">
                                                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                                                            <span className="break-all">{run.repository}</span>
                                                            <span>Elapsed <span className="tabular-nums text-foreground">{duration(run.elapsedMs)}</span></span>
                                                            <span>{run.children} sub-agent{run.children === 1 ? '' : 's'}</span>
                                                            <span>{run.touched} changed · {run.claimed} claimed</span>
                                                        </div>
                                                        <div className="flex flex-wrap gap-3">
                                                            <Link to="/jobs/$jobId" params={{ jobId: run.jobId }} className={external}>Open job</Link>
                                                            {run.issueUrl ? <a href={run.issueUrl} target="_blank" rel="noreferrer" className={external}>Source issue <ArrowUpRightIcon className="size-3" aria-hidden="true" /></a> : null}
                                                            {run.pullRequestUrl ? <a href={run.pullRequestUrl} target="_blank" rel="noreferrer" className={external}>Pull request <ArrowUpRightIcon className="size-3" aria-hidden="true" /></a> : null}
                                                        </div>
                                                    </CardContent>
                                                </Card>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ))}
                    </div>
                )}
            </Section>

            <Section
                id="obs-failures"
                title="Failure clusters"
                description="Recent failed and timed-out jobs, grouped by cause, repository and model. A cluster is a place to look, not a diagnosis."
            >
                {failed.isLoading || timedOut.isLoading ? <ListSkeleton rows={2} /> : !clusters.length ? (
                    <EmptyState icon={<TriangleAlertIcon />} title="No recent failures">Nothing failed or timed out in the jobs loaded here.</EmptyState>
                ) : (
                    <div className="grid gap-2">
                        {clusters.map((cluster) => (
                            <div key={cluster.key} className="rounded-md border p-3 text-sm">
                                <div className="mb-1 flex flex-wrap items-center gap-2">
                                    <Badge variant="destructive">{failureOf(cluster.failureKind)}</Badge>
                                    <Badge variant="outline">{cluster.count} job{cluster.count === 1 ? '' : 's'}</Badge>
                                    <span className="text-muted-foreground">{cluster.repository}</span>
                                    <span className="text-muted-foreground">{cluster.model}</span>
                                    <span className="ml-auto text-xs text-muted-foreground">last {relativeTime(cluster.lastAt, now)}</span>
                                </div>
                                <ul className="grid gap-1 text-xs">
                                    {cluster.examples.map((example) => (
                                        <li key={example.id} className="flex min-w-0 flex-wrap items-center gap-2">
                                            <Link to="/jobs/$jobId" params={{ jobId: example.id }} className={jobLink}>{example.ref}</Link>
                                            <span className="min-w-0 break-words text-muted-foreground">{example.title}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ))}
                    </div>
                )}
            </Section>

            <EvaluationPanel />

            <ExperimentPanel jobs={jobs} />

            <ToolAndTracePanel enabled={enabled} jobs={jobs} />

            <Section
                id="obs-forecast"
                title="Cost forecast"
                description="Month-to-date spend, the daily average so far, a straight-line projection to month end, and any budget thresholds already crossed."
            >
                {costs.isLoading ? <ListSkeleton rows={2} /> : costs.isError ? (
                    <Notice tone="err" title="Could not load costs">{costs.error.message}</Notice>
                ) : !forecast ? null : (
                    <div className="grid gap-3">
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <Stat label="Month to date" value={formatUsd(forecast.monthToDateUsd, forecast.currency)} />
                            <Stat label={`Daily average · ${forecast.daysElapsed} days`} value={formatUsd(forecast.dailyAverageUsd, forecast.currency)} />
                            <Stat label="Projected month end" value={formatUsd(forecast.projectedUsd, forecast.currency)} tone={forecast.budgetWarnings.some((entry) => entry.state === 'over') ? 'err' : forecast.budgetWarnings.length ? 'warn' : 'plain'} />
                            <Stat label="Days left" value={forecast.daysLeft} />
                        </div>
                        {forecast.budgetWarnings.length ? (
                            <ul className="grid gap-1 text-sm" aria-label="Budget warnings">
                                {forecast.budgetWarnings.map((warning) => (
                                    <li key={warning.scope} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
                                        <StatusBadge tone={warning.state === 'over' ? 'err' : 'warn'}>{warning.state === 'over' ? 'Over budget' : 'Near budget'}</StatusBadge>
                                        <span className="font-medium break-all">{warning.scope}</span>
                                        <span className="text-muted-foreground">
                                            {formatUsd(warning.spentUsd, forecast.currency)} of {formatUsd(warning.budgetUsd, forecast.currency)} · {formatPercent(warning.percent / 100, 0)}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : forecast.budgetsConfigured ? (
                            <Notice tone="ok" title="Within budget">Every project with a monthly budget is still below its warning threshold.</Notice>
                        ) : (
                            <Notice tone="info" title="No monthly budgets set">
                                Set a monthly budget per project in <Link to="/settings" className={external}>Settings</Link> to get warnings here.
                            </Notice>
                        )}
                        {costs.data?.missingPrices.length ? (
                            <p className="text-xs text-muted-foreground">
                                {costs.data.missingPrices.length} model{costs.data.missingPrices.length === 1 ? ' has' : 's have'} no known price, so their spend is zero in this forecast.
                            </p>
                        ) : null}
                    </div>
                )}
            </Section>

            <CostAnomalyPanel byDay={costs.data?.byDay ?? []} currency={costs.data?.currency ?? 'USD'} />

            <RunCompare jobs={jobs} enabled={enabled} />
        </div>
    );
}

function CostCell({ cost }: { cost: { inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number | null; priced: boolean } | null | undefined }) {
    if (!cost) return <span className="text-muted-foreground">Not reported</span>;
    return (
        <span>
            {cost.inputTokens.toLocaleString()} in · {cost.outputTokens.toLocaleString()} out
            {cost.cachedTokens ? ` · ${cost.cachedTokens.toLocaleString()} cached` : ''}
            <br />
            {cost.priced ? formatUsd(cost.costUsd) : 'No price known'}
        </span>
    );
}

function RunCompare({ jobs, enabled }: { jobs: ObservabilityJob[]; enabled: boolean }) {
    const [left, setLeft] = useState('');
    const [right, setRight] = useState('');
    const leftId = left || jobs[0]?.id || '';
    const rightId = right || jobs[1]?.id || '';
    const leftJob = jobs.find((job) => job.id === leftId);
    const rightJob = jobs.find((job) => job.id === rightId);
    const leftCost = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId: leftId } }), enabled: enabled && Boolean(leftId) });
    const rightCost = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId: rightId } }), enabled: enabled && Boolean(rightId) });
    const capabilities = useQuery({ ...orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }), enabled, staleTime: 15_000 });
    const options = jobs.map((job) => ({ value: job.id, label: `${refOf(job)} · ${job.issueTitle || job.repositoryFullName}` }));

    const row = (key: string, label: ReactNode, a: ReactNode, b: ReactNode) => (
        <TableRow key={key}>
            <th scope="row" className="px-3 py-2 text-left align-top font-medium text-muted-foreground">{label}</th>
            <td className="px-3 py-2 align-top break-words">{a}</td>
            <td className="px-3 py-2 align-top break-words">{b}</td>
        </TableRow>
    );
    const jobCell = (job: ObservabilityJob | undefined) =>
        job ? (
            <span className="grid gap-1">
                <Link to="/jobs/$jobId" params={{ jobId: job.id }} className={jobLink}>{refOf(job)}</Link>
                <span className="text-muted-foreground">{job.issueTitle || '—'}</span>
            </span>
        ) : '—';

    return (
        <>
        <Section
            id="obs-runtime"
            title="Runtime capabilities"
            description={capabilities.data ? `${capabilities.data.runtime}: what is really available, not what is planned.` : 'Checking the configured runtime…'}
        >
            {capabilities.isLoading ? <ListSkeleton rows={2} /> : capabilities.isError ? (
                <Notice tone="err" title="Could not probe the runtime">{capabilities.error.message}</Notice>
            ) : capabilities.data ? (
                <div className="grid gap-2">
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {([
                            ['docker', 'Docker worker'],
                            ['git', 'Git'],
                            ['shell', 'Shell'],
                            ['browser', 'Browser'],
                            ['lsp', 'LSP'],
                            ['mcp', 'MCP'],
                            ['steering', 'Steering'],
                            ['pause', 'Pause'],
                            ['checkpoints', 'Checkpoints'],
                            ['canary', 'Canary'],
                            ['warmPool', 'Warm pool'],
                            ['draining', 'Draining'],
                            ['kubernetes', 'Kubernetes'],
                            ['ssh', 'SSH'],
                            ['deterministicClock', 'Deterministic clock'],
                        ] as const).map(([key, label]) => {
                            const ok = capabilities.data[key];
                            const reason = capabilities.data.unavailable?.[key];
                            return (
                                <div key={key} className="flex items-start gap-2 rounded-md border bg-card px-3 py-2 text-sm">
                                    {ok ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-label="Available" /> : <XIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Unavailable" />}
                                    <span className="min-w-0">
                                        <span className={ok ? 'font-medium' : 'text-muted-foreground'}>{label}</span>
                                        {!ok && reason ? <span className="block text-xs text-muted-foreground">{reason}</span> : null}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                    {capabilities.data.detail ? <p className="text-xs text-muted-foreground">{capabilities.data.detail}</p> : null}
                </div>
            ) : null}
        </Section>
        <Section
            id="obs-compare"
            title="Run compare"
            description="Two recent jobs side by side: state, duration, model, tokens and cost (when reported), failure and links."
        >
            {!jobs.length ? (
                <EmptyState icon={<GitCompareIcon />} title="No recent jobs">Once jobs run, pick two here to compare them.</EmptyState>
            ) : (
                <div className="grid gap-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <SelectField label="Left job" value={leftId} options={options} onChange={(value) => setLeft(value)} />
                        <SelectField label="Right job" value={rightId} options={options} onChange={(value) => setRight(value)} />
                    </div>
                    {leftId === rightId ? <Notice tone="warn" title="Same job on both sides">Pick two different jobs to see a comparison.</Notice> : null}
                    <div className="overflow-x-auto rounded-md border">
                        <table className="w-full min-w-[36rem] text-sm">
                            <caption className="sr-only">Side-by-side comparison of two agent jobs</caption>
                            <thead>
                                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                                    <th scope="col" className="px-3 py-2 font-medium">Field</th>
                                    <th scope="col" className="px-3 py-2 font-medium">Left</th>
                                    <th scope="col" className="px-3 py-2 font-medium">Right</th>
                                </tr>
                            </thead>
                            <tbody>
                                {row('job', 'Job', jobCell(leftJob), jobCell(rightJob))}
                                {row(
                                    'state',
                                    'State',
                                    leftJob ? <StatusBadge tone={toneForState(leftJob.state)}>{stateMeta(leftJob).label}</StatusBadge> : '—',
                                    rightJob ? <StatusBadge tone={toneForState(rightJob.state)}>{stateMeta(rightJob).label}</StatusBadge> : '—',
                                )}
                                {row('repository', 'Repository', leftJob?.repositoryFullName ?? '—', rightJob?.repositoryFullName ?? '—')}
                                {row('model', 'Model', leftJob ? modelOf(leftJob) : '—', rightJob ? modelOf(rightJob) : '—')}
                                {row('started', 'Started', leftJob ? relativeTime(leftJob.startedAt) : '—', rightJob ? relativeTime(rightJob.startedAt) : '—')}
                                {row('duration', 'Duration', duration(leftJob?.durationMs), duration(rightJob?.durationMs))}
                                {row(
                                    'tokens',
                                    <span className="inline-flex items-center gap-1"><CoinsIcon className="size-3.5" aria-hidden="true" />Tokens &amp; cost</span>,
                                    leftCost.isLoading ? '…' : <CostCell cost={leftCost.data} />,
                                    rightCost.isLoading ? '…' : <CostCell cost={rightCost.data} />,
                                )}
                                {row('failure', 'Failure', leftJob ? failureOf(leftJob.failureKind) : '—', rightJob ? failureOf(rightJob.failureKind) : '—')}
                                {row(
                                    'links',
                                    'Links',
                                    leftJob ? (
                                        <span className="flex flex-wrap gap-2">
                                            <Link to="/jobs/$jobId" params={{ jobId: leftJob.id }} className={external}>Open</Link>
                                            {leftJob.issueUrl ? <a href={leftJob.issueUrl} target="_blank" rel="noreferrer" className={external}>Source <ArrowUpRightIcon className="size-3" aria-hidden="true" /></a> : null}
                                        </span>
                                    ) : '—',
                                    rightJob ? (
                                        <span className="flex flex-wrap gap-2">
                                            <Link to="/jobs/$jobId" params={{ jobId: rightJob.id }} className={external}>Open</Link>
                                            {rightJob.issueUrl ? <a href={rightJob.issueUrl} target="_blank" rel="noreferrer" className={external}>Source <ArrowUpRightIcon className="size-3" aria-hidden="true" /></a> : null}
                                        </span>
                                    ) : '—',
                                )}
                            </tbody>
                        </table>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        <WrenchIcon className="mr-1 inline size-3" aria-hidden="true" />
                        Tokens and cost appear only when the agent host reported them for that job.
                    </p>
                </div>
            )}
        </Section>
        </>
    );
}

/** Local table primitives, so the dashboard does not depend on another shared module for four rows. */
function TableRow({ children }: { children: ReactNode }) {
    return <tr className="border-b last:border-0">{children}</tr>;
}
