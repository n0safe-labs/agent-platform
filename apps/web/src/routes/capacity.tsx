import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { AlertTriangleIcon, CoinsIcon, DownloadIcon, GaugeIcon, ServerIcon, TrendingDownIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { downloadTextFile } from '@/components/assistant/download';
import { EmptyState, Field, ListSkeleton, Notice, PageHeader, SelectField, Stat, StatusBadge } from '@/components/app/kit';
import { CostBars, QueueChart } from '@/components/capacity/charts';
import { BudgetWarnings, ChargebackTable, OptimizerTable, QueueWaitTable, SnapshotTable, WasteList } from '@/components/capacity/panels';
import { capacitySnapshot, snapshotCsv, snapshotFilename } from '@/components/capacity/snapshot';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cancellationEconomics, chargeback, costModel, detectWaste, forecastQueue, optimizeModels, projectLoad, projectOf, queueWaitEstimates } from '@/lib/capacity';
import { duration, stateMeta } from '@/lib/format';
import { formatUsd, isActive, jobsSince } from '@/lib/observability';

export const Route = createFileRoute('/capacity')({
    head: () => ({ meta: [{ title: 'Capacity & Economics · Agent Platform' }] }),
    component: CapacityPage,
});

type JobRow = InferContractRouterOutputs<AppContract>['agentJobs']['list']['jobs'][number];

const money = (value: number | null | undefined, currency = 'USD') => (value === null || value === undefined || Number.isNaN(value) ? '—' : formatUsd(value, currency));
const average = (values: ReadonlyArray<number>): number | null => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const numberOr = (raw: string, fallback: number): number => {
    const parsed = Number(raw);
    return raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

function CapacityPage() {
    const [mounted, setMounted] = useState(false);
    const [selectedJobId, setSelectedJobId] = useState('');
    const [arrivalsInput, setArrivalsInput] = useState('');
    const [concurrencyInput, setConcurrencyInput] = useState('');
    const [serviceInput, setServiceInput] = useState('');
    const [queueInput, setQueueInput] = useState('');
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    const ready = mounted && isMember;

    const jobsQuery = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), enabled: ready, refetchInterval: 20_000 });
    const costsQuery = useQuery({ ...orpc.costs.overview.queryOptions({ input: { period: 'month' } }), enabled: ready, refetchInterval: 60_000 });
    const healthQuery = useQuery({ ...orpc.agentJobs.runtimeHealth.queryOptions({ input: {} }), enabled: ready, refetchInterval: 30_000 });
    const pricingQuery = useQuery({ ...orpc.agentJobs.pricing.queryOptions({ input: {} }), enabled: ready, staleTime: 60_000 });
    const repositoriesQuery = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: ready, staleTime: 60_000 });

    const recentJobs = jobsQuery.data?.jobs;

    useEffect(() => {
        const list = recentJobs ?? [];
        if (selectedJobId && list.some((job) => job.id === selectedJobId)) return;
        const preferred = list.find((job) => isActive(job.state) || job.state === 'QUEUED') ?? list[0];
        setSelectedJobId(preferred?.id ?? '');
    }, [recentJobs, selectedJobId]);

    const selectedCostQuery = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId: selectedJobId } }), enabled: ready && Boolean(selectedJobId), staleTime: 30_000 });
    const selectedEventsQuery = useQuery({
        ...orpc.agentJobs.events.queryOptions({ input: { jobId: selectedJobId, limit: 500, tail: true } }),
        enabled: ready && Boolean(selectedJobId),
        refetchInterval: 15_000,
    });

    const costByJob = useMemo(() => new Map((costsQuery.data?.topJobs ?? []).map((row) => [row.id, row.costUsd] as const)), [costsQuery.data]);
    const jobs = recentJobs ?? [];
    const periodJobs = useMemo(() => jobsSince(jobs, costsQuery.data?.since), [jobs, costsQuery.data?.since]);
    const successes = periodJobs.filter((job) => job.state === 'SUCCEEDED').length;
    const cost = costsQuery.data
        ? costModel(
              {
                  currency: costsQuery.data.currency,
                  totalCostUsd: costsQuery.data.totals.costUsd,
                  byDay: costsQuery.data.byDay,
                  byProject: costsQuery.data.byProject,
                  successes,
                  budgetsConfigured: costsQuery.data.budgetsConfigured,
              },
              new Date(),
          )
        : null;
    const currency = costsQuery.data?.currency ?? 'USD';

    const loads = useMemo(() => projectLoad(jobs), [jobs]);
    const snapshot = useMemo(() => capacitySnapshot(loads), [loads]);
    const waits = useMemo(() => queueWaitEstimates(jobs), [jobs]);
    const charge = useMemo(() => chargeback(jobs, costByJob), [jobs, costByJob]);
    const suggestions = useMemo(() => optimizeModels(costsQuery.data?.byModel ?? [], pricingQuery.data?.prices ?? []), [costsQuery.data, pricingQuery.data]);
    const waste = useMemo(() => detectWaste(selectedEventsQuery.data?.events ?? []), [selectedEventsQuery.data]);

    const selectedJob = jobs.find((job) => job.id === selectedJobId) ?? null;
    const completedDurations = periodJobs.flatMap((job) => (typeof job.durationMs === 'number' && job.durationMs > 0 ? [job.durationMs] : [])).sort((a, b) => a - b);
    const medianDuration = completedDurations.length ? completedDurations[Math.floor(completedDurations.length / 2)] : null;
    const averageSuccessDuration = average(periodJobs.flatMap((job) => (job.state === 'SUCCEEDED' && typeof job.durationMs === 'number' && job.durationMs > 0 ? [job.durationMs] : [])));
    const sameProjectDuration = average(
        selectedJob
            ? periodJobs.flatMap((job) => (job.state === 'SUCCEEDED' && projectOf(job) === projectOf(selectedJob) && typeof job.durationMs === 'number' && job.durationMs > 0 ? [job.durationMs] : []))
            : [],
    );
    const successCosts = periodJobs.flatMap((job) => {
        if (job.state !== 'SUCCEEDED') return [];
        const value = costByJob.get(job.id);
        return typeof value === 'number' ? [value] : [];
    });
    const averageSuccessCost = average(successCosts);
    const finished = periodJobs.filter((job) => ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(job.state)).length;
    const successRate = finished ? successes / finished : null;
    const cancellation = selectedJob
        ? cancellationEconomics({
              elapsedMs: selectedJob.startedAt ? Math.max(0, Date.now() - new Date(selectedJob.startedAt).getTime()) : null,
              spentUsd: selectedCostQuery.data?.costUsd ?? null,
              averageCostUsd: averageSuccessCost,
              averageDurationMs: sameProjectDuration ?? averageSuccessDuration,
              successRate,
          })
        : null;

    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const arrivalsSample = jobs.filter((job) => new Date(job.createdAt).getTime() >= dayAgo).length;
    const derivedArrivals = Math.max(0.1, arrivalsSample / 24);
    const configuredConcurrency = (repositoriesQuery.data?.repositories ?? []).filter((repository) => repository.enabled).reduce((sum, repository) => sum + repository.maxConcurrentJobs, 0);
    const observedActive = loads.reduce((sum, row) => sum + row.active, 0);
    const derivedConcurrency = configuredConcurrency || observedActive || 1;
    const derivedDuration = medianDuration ? Math.max(1, Math.round(medianDuration / 60_000)) : 30;
    const derivedQueue = jobs.filter((job) => job.state === 'QUEUED').length;
    const effectiveConcurrency = Math.max(0, numberOr(concurrencyInput, derivedConcurrency));
    const forecast = forecastQueue({
        arrivalsPerHour: numberOr(arrivalsInput, derivedArrivals),
        concurrency: effectiveConcurrency,
        avgServiceMinutes: Math.max(0.5, numberOr(serviceInput, derivedDuration)),
        currentQueue: Math.max(0, numberOr(queueInput, derivedQueue)),
        horizonHours: 8,
        stepMinutes: 10,
    });

    if (!mounted) return <ListSkeleton rows={5} />;
    if (!isMember) {
        return (
            <div>
                <PageHeader title="Capacity & Economics" description="Live load, spend, chargeback, model prices, waste, forecasts and cancellation economics." />
                <Notice tone="warn" title="Members only">Sign in with a member account to see capacity and cost data.</Notice>
            </div>
        );
    }

    const runtime = healthQuery.data?.workerRuntime;
    const providers = healthQuery.data?.providers ?? [];
    const unavailableProviders = providers.filter((provider) => !provider.available);

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Capacity & Economics"
                description="What the worker pool is doing, what it costs, who should pay for it, and what to change. Live sections use the recent jobs and recorded costs; the forecasts are clearly marked estimates."
                actions={
                    healthQuery.data ? (
                        <span title={runtime?.detail ?? undefined}>
                            <StatusBadge tone={runtime?.ok ? 'ok' : 'err'}>{runtime?.ok ? `Runtime: ${runtime.name}` : `Runtime down: ${runtime?.name ?? 'unknown'}`}</StatusBadge>
                        </span>
                    ) : null
                }
            />

            <section aria-labelledby="capacity-live" className="grid gap-3">
                <div>
                    <h2 id="capacity-live" className="flex items-center gap-2 text-lg font-semibold tracking-tight"><GaugeIcon className="size-4" aria-hidden="true" />Live capacity</h2>
                    <p className="text-sm text-muted-foreground">Active and queued jobs per project, worker health, and waits observed on jobs that started.</p>
                </div>
                {jobsQuery.isError ? <Notice tone="err" title="Could not load jobs">{jobsQuery.error.message}</Notice> : null}
                {healthQuery.isError ? <Notice tone="err" title="Could not load runtime health">{healthQuery.error.message}</Notice> : null}
                {runtime && !runtime.ok ? <Notice tone="err" title="The worker runtime is down">{runtime.detail ?? 'The runtime reported a failure.'}</Notice> : null}
                {unavailableProviders.length ? <Notice tone="warn" title="Some model providers are unavailable">{unavailableProviders.map((provider) => provider.name).join(', ')} cannot run jobs right now.</Notice> : null}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <Stat label="Active" value={loads.reduce((sum, row) => sum + row.active, 0)} tone={loads.some((row) => row.active) ? 'info' : 'plain'} />
                    <Stat label="Queued" value={loads.reduce((sum, row) => sum + row.queued, 0)} tone={loads.some((row) => row.queued) ? 'warn' : 'plain'} />
                    <Stat label="Waiting for input" value={loads.reduce((sum, row) => sum + row.waiting, 0)} />
                    <Stat label="Providers ready" value={`${providers.filter((provider) => provider.available).length} of ${providers.length}`} tone={unavailableProviders.length ? 'warn' : providers.length ? 'ok' : 'plain'} />
                </div>
                <div className="grid gap-3 lg:grid-cols-2">
                    <Card>
                        <CardHeader>
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                    <CardTitle className="text-base">Load by project</CardTitle>
                                    <CardDescription>Recent jobs, including sub-agents. “Waiting” is part of active; the bar is each project&apos;s share of active and queued work.</CardDescription>
                                </div>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={!snapshot.rows.length}
                                    onClick={() => downloadTextFile(snapshotFilename(), snapshotCsv(snapshot), 'text/csv;charset=utf-8')}
                                >
                                    <DownloadIcon className="size-4" aria-hidden="true" /> Export CSV
                                </Button>
                            </div>
                        </CardHeader>
                        <CardContent>{jobsQuery.isLoading ? <ListSkeleton rows={3} /> : <SnapshotTable snapshot={snapshot} />}</CardContent>
                    </Card>
                    <Card>
                        <CardHeader><CardTitle className="text-base">Observed queue wait</CardTitle><CardDescription>Creation to start for jobs that started in the last 7 days. A project with no started job has no estimate.</CardDescription></CardHeader>
                        <CardContent>{jobsQuery.isLoading ? <ListSkeleton rows={3} /> : <QueueWaitTable rows={waits} />}</CardContent>
                    </Card>
                </div>
                {healthQuery.data ? (
                    <Card>
                        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><ServerIcon className="size-4" aria-hidden="true" />Worker runtime</CardTitle><CardDescription>{healthQuery.data.workerRuntime.name} · AHP {healthQuery.data.ahpProtocolVersion}</CardDescription></CardHeader>
                        <CardContent className="flex flex-wrap gap-2">
                            {providers.length ? providers.map((provider) => <StatusBadge key={provider.id} tone={provider.available ? 'ok' : 'err'}>{provider.name}</StatusBadge>) : <span className="text-sm text-muted-foreground">No providers reported.</span>}
                        </CardContent>
                    </Card>
                ) : null}
            </section>

            <section aria-labelledby="capacity-costs" className="grid gap-3">
                <div>
                    <h2 id="capacity-costs" className="flex items-center gap-2 text-lg font-semibold tracking-tight"><CoinsIcon className="size-4" aria-hidden="true" />Cost model</h2>
                    <p className="text-sm text-muted-foreground">Month-to-date spend, cost per success, daily average, month-end projection and budget warnings. Successes are counted among loaded jobs in the same window, so a very busy month is a sample.</p>
                </div>
                {costsQuery.isError ? <Notice tone="err" title="Could not load costs">{costsQuery.error.message}</Notice> : null}
                {!cost ? null : (
                    <>
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                            <Stat label="Month to date" value={money(cost.totalUsd, cost.currency)} />
                            <Stat label="Cost per success" value={money(cost.costPerSuccessUsd, cost.currency)} />
                            <Stat label={`Daily average · ${cost.daysElapsed}d`} value={money(cost.dailyAverageUsd, cost.currency)} />
                            <Stat label="Projected month end" value={money(cost.projectedMonthUsd, cost.currency)} tone={cost.budgetWarnings.some((warning) => warning.state === 'over') ? 'err' : cost.budgetWarnings.length ? 'warn' : 'plain'} />
                        </div>
                        <div className="grid gap-3 lg:grid-cols-2">
                            <Card>
                                <CardHeader><CardTitle className="text-base">Daily spend</CardTitle><CardDescription>{cost.daysLeft} day{cost.daysLeft === 1 ? '' : 's'} left in the month. The bar chart and table use the same numbers.</CardDescription></CardHeader>
                                <CardContent>{costsQuery.isLoading ? <ListSkeleton rows={2} /> : <CostBars series={costsQuery.data?.byDay ?? []} currency={cost.currency} />}</CardContent>
                            </Card>
                            <Card>
                                <CardHeader><CardTitle className="flex items-center gap-2 text-base"><AlertTriangleIcon className="size-4" aria-hidden="true" />Budget warnings</CardTitle><CardDescription>Warn and over states come from the budgets configured in Settings.</CardDescription></CardHeader>
                                <CardContent><BudgetWarnings warnings={cost.budgetWarnings} budgetsConfigured={cost.budgetsConfigured} currency={cost.currency} /></CardContent>
                            </Card>
                        </div>
                        <div className="grid gap-3 lg:grid-cols-2">
                            <Card>
                                <CardHeader><CardTitle className="text-base">By project</CardTitle><CardDescription>Period spend and month-to-date budget progress.</CardDescription></CardHeader>
                                <CardContent>
                                    {(costsQuery.data?.byProject.length ?? 0) === 0 ? <EmptyState title="No project spend yet">Projects appear once an agent reports usage.</EmptyState> : (
                                        <div className="overflow-x-auto">
                                            <table className="w-full min-w-96 text-sm">
                                                <caption className="sr-only">Spend by project</caption>
                                                <thead><tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground"><th scope="col" className="py-2 pr-3 font-medium">Project</th><th scope="col" className="py-2 pr-3 text-right font-medium">Period</th><th scope="col" className="py-2 pr-3 text-right font-medium">Jobs</th><th scope="col" className="py-2 pr-3 text-right font-medium">Month</th><th scope="col" className="py-2 text-right font-medium">Budget</th></tr></thead>
                                                <tbody>
                                                    {(costsQuery.data?.byProject ?? []).map((project) => (
                                                        <tr key={project.scope} className="border-b last:border-0">
                                                            <th scope="row" className="max-w-44 truncate py-2 pr-3 text-left font-normal" title={project.scope}>{project.scope}</th>
                                                            <td className="py-2 pr-3 text-right tabular-nums">{money(project.costUsd, cost.currency)}</td>
                                                            <td className="py-2 pr-3 text-right tabular-nums">{project.jobs}</td>
                                                            <td className="py-2 pr-3 text-right tabular-nums">{money(project.monthCostUsd, cost.currency)}</td>
                                                            <td className="py-2 text-right tabular-nums">{project.budget === null ? '—' : `${money(project.monthCostUsd, cost.currency)} / ${money(project.budget, cost.currency)}${project.percent === null ? '' : ` · ${project.percent.toFixed(0)}%`}`}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </CardContent>
                            </Card>
                            <Card>
                                <CardHeader><CardTitle className="text-base">By model</CardTitle><CardDescription>A model with no configured price shows as unpriced and contributes zero to spend.</CardDescription></CardHeader>
                                <CardContent>
                                    {(costsQuery.data?.byModel.length ?? 0) === 0 ? <EmptyState title="No model usage yet">Model names appear when the agent host reports them.</EmptyState> : (
                                        <div className="overflow-x-auto">
                                            <table className="w-full min-w-96 text-sm">
                                                <caption className="sr-only">Spend by model</caption>
                                                <thead><tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground"><th scope="col" className="py-2 pr-3 font-medium">Model</th><th scope="col" className="py-2 pr-3 text-right font-medium">Cost</th><th scope="col" className="py-2 pr-3 text-right font-medium">Tokens</th><th scope="col" className="py-2 pr-3 text-right font-medium">Jobs</th><th scope="col" className="py-2 text-right font-medium">Price</th></tr></thead>
                                                <tbody>
                                                    {(costsQuery.data?.byModel ?? []).map((model) => (
                                                        <tr key={`${model.provider}\u0000${model.model}`} className="border-b last:border-0">
                                                            <th scope="row" className="max-w-48 truncate py-2 pr-3 text-left font-normal" title={`${model.provider} ${model.model}`}>{model.model}<span className="block text-xs text-muted-foreground">{model.provider}</span></th>
                                                            <td className="py-2 pr-3 text-right tabular-nums">{money(model.costUsd, cost.currency)}</td>
                                                            <td className="py-2 pr-3 text-right tabular-nums">{model.tokens.toLocaleString()}</td>
                                                            <td className="py-2 pr-3 text-right tabular-nums">{model.jobs}</td>
                                                            <td className="py-2 text-right">{model.priced ? <Badge variant="outline">Priced</Badge> : <Badge variant="outline" className="border-transparent bg-warning/15 text-warning">Unpriced</Badge>}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                    {costsQuery.data?.missingPrices.length ? <p className="mt-2 text-xs text-muted-foreground">{costsQuery.data.missingPrices.length} model{costsQuery.data.missingPrices.length === 1 ? ' has' : 's have'} no configured price: {costsQuery.data.missingPrices.map((entry) => `${entry.provider} ${entry.model}`).join(', ')}. Spend for them is zero here, not free.</p> : null}
                                </CardContent>
                            </Card>
                        </div>
                    </>
                )}
            </section>

            <section aria-labelledby="capacity-chargeback" className="grid gap-3">
                <div>
                    <h2 id="capacity-chargeback" className="text-lg font-semibold tracking-tight">Chargeback</h2>
                    <p className="text-sm text-muted-foreground">Attribution by project, model, trigger and actor from the loaded jobs. Cost is joined only where the costs API returned a row; everything else is marked unpriced rather than allocated.</p>
                </div>
                <Card>
                    <CardHeader><CardTitle className="text-base">Who used what</CardTitle><CardDescription>“Unknown” means the job did not carry that field. “Unpriced” means no cost row was available for that job.</CardDescription></CardHeader>
                    <CardContent>{jobsQuery.isLoading ? <ListSkeleton rows={4} /> : <ChargebackTable data={charge} currency={currency} />}</CardContent>
                </Card>
            </section>

            <section aria-labelledby="capacity-optimizer" className="grid gap-3">
                <div>
                    <h2 id="capacity-optimizer" className="flex items-center gap-2 text-lg font-semibold tracking-tight"><TrendingDownIcon className="size-4" aria-hidden="true" />Model price optimizer</h2>
                    <p className="text-sm text-muted-foreground">Estimator only: configured prices applied to observed token totals. It does not model quality, caching, retries or a different context length. Trial a change on one project before switching everything.</p>
                </div>
                <Card>
                    <CardHeader><CardTitle className="text-base">Cheaper configured options</CardTitle><CardDescription>Only exact model prices are suggested; wildcard and prefix prices are not treated as models.</CardDescription></CardHeader>
                    <CardContent>
                        {pricingQuery.isLoading ? <ListSkeleton rows={3} /> : pricingQuery.isError ? <Notice tone="err" title="Could not load prices">{pricingQuery.error.message}</Notice> : <OptimizerTable suggestions={suggestions} currency={currency} />}
                        {pricingQuery.data ? <p className="mt-2 text-xs text-muted-foreground">{pricingQuery.data.prices.length} price{pricingQuery.data.prices.length === 1 ? '' : 's'} configured in {pricingQuery.data.currency}. A suggestion is a question to test, not a recommendation to switch.</p> : null}
                    </CardContent>
                </Card>
            </section>

            <section aria-labelledby="capacity-selected" className="grid gap-3">
                <div>
                    <h2 id="capacity-selected" className="text-lg font-semibold tracking-tight">Waste & cancellation</h2>
                    <p className="text-sm text-muted-foreground">Both panels follow one selected job: its repeated tool calls and whether finishing it is likely to cost more than starting over.</p>
                </div>
                <Card>
                    <CardHeader><CardTitle className="text-base">Selected job</CardTitle><CardDescription>Defaults to a running or queued job; change it to inspect another run.</CardDescription></CardHeader>
                    <CardContent className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                        <SelectField
                            label="Job"
                            value={selectedJobId}
                            options={jobs.slice(0, 60).map((job) => ({ value: job.id, label: `${job.sourceRef || job.id.slice(0, 8)} · ${job.issueTitle || 'Untitled'} · ${stateMeta(job).label}` }))}
                            onChange={(value) => setSelectedJobId(value)}
                            placeholder={jobs.length ? 'Choose a job…' : 'No recent jobs'}
                            disabled={!jobs.length}
                        />
                        {selectedJob ? <Link to="/jobs/$jobId" params={{ jobId: selectedJob.id }} className="text-sm font-medium underline underline-offset-4">Open job →</Link> : null}
                    </CardContent>
                </Card>
                <div className="grid gap-3 lg:grid-cols-2">
                    <Card>
                        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><AlertTriangleIcon className="size-4" aria-hidden="true" />Waste detector</CardTitle><CardDescription>Heuristic over the selected job&apos;s latest events (up to 500): identical reads, identical tool calls, and test commands run more than once. Not every repeat is waste.</CardDescription></CardHeader>
                        <CardContent className="grid gap-2">
                            {!selectedJobId ? <p className="text-sm text-muted-foreground">Choose a job to inspect.</p> : selectedEventsQuery.isLoading ? <ListSkeleton rows={3} /> : selectedEventsQuery.isError ? <Notice tone="err" title="Could not load events">{selectedEventsQuery.error.message}</Notice> : (
                                <>
                                    <WasteList findings={waste} />
                                    <p className="text-xs text-muted-foreground">{selectedEventsQuery.data?.events.length ?? 0} events loaded. Older events are not examined.</p>
                                </>
                            )}
                        </CardContent>
                    </Card>
                    <Card>
                        <CardHeader><CardTitle className="text-base">Cancellation economics</CardTitle><CardDescription>Estimator only: actual spend is projected forward linearly, and a restart is compared using the observed cost and success rate of similar jobs.</CardDescription></CardHeader>
                        <CardContent className="grid gap-3">
                            {!selectedJob ? <p className="text-sm text-muted-foreground">Choose a job to estimate.</p> : ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(selectedJob.state) ? (
                                <p className="text-sm text-muted-foreground">This job is {stateMeta(selectedJob).label.toLowerCase()}. Cancellation economics applies to queued and running jobs.</p>
                            ) : selectedCostQuery.isLoading ? <ListSkeleton rows={2} /> : !cancellation?.available ? (
                                <Notice tone="warn" title="Not enough cost data">{cancellation?.reason ?? 'The cost API returned no price for this job.'}</Notice>
                            ) : (
                                <>
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        <Stat label="Spent so far" value={money(selectedCostQuery.data?.costUsd ?? null, currency)} />
                                        <Stat label="Estimated remaining" value={money(cancellation.remainingUsd, currency)} tone={cancellation.recommendation === 'cancel' ? 'warn' : 'plain'} />
                                        <Stat label="Restart cost" value={money(cancellation.restartUsd, currency)} />
                                        <Stat label="Restart, success-adjusted" value={money(cancellation.restartExpectedUsd, currency)} />
                                    </div>
                                    <p className="flex flex-wrap items-center gap-2 text-sm">
                                        <StatusBadge tone={cancellation.recommendation === 'cancel' ? 'warn' : 'ok'}>{cancellation.recommendation === 'cancel' ? 'Finishing looks more expensive' : 'Finishing looks cheaper'}</StatusBadge>
                                        <span className="text-muted-foreground">{cancellation.reason}</span>
                                    </p>
                                    <p className="text-xs text-muted-foreground">Elapsed {duration((cancellation.elapsedMinutes ?? 0) * 60_000)}. Success rate used for the restart adjustment: {successRate === null ? 'unknown' : `${(successRate * 100).toFixed(0)}%`}.</p>
                                </>
                            )}
                        </CardContent>
                    </Card>
                </div>
            </section>

            <section aria-labelledby="capacity-forecast" className="grid gap-3">
                <div>
                    <h2 id="capacity-forecast" className="text-lg font-semibold tracking-tight">Capacity forecast</h2>
                    <p className="text-sm text-muted-foreground">A pure planning model: arrivals are spread evenly, every job takes the same average time, and at most the configured concurrency runs. It is not a live queue and does not know job size, priority or retries.</p>
                </div>
                <Card>
                    <CardHeader><CardTitle className="text-base">Inputs</CardTitle><CardDescription>Defaults come from the loaded jobs and the enabled project limits. Override any value to ask “what if?”.</CardDescription></CardHeader>
                    <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <Field label="Arrivals per hour" hint={`Default ${derivedArrivals.toFixed(1)} from the last 24 hours`}><Input inputMode="decimal" type="number" min={0} step="0.1" value={arrivalsInput} placeholder={derivedArrivals.toFixed(1)} onChange={(event) => setArrivalsInput(event.target.value)} /></Field>
                        <Field label="Worker concurrency" hint={`Default ${derivedConcurrency} from project limits`}><Input inputMode="numeric" type="number" min={0} step="1" value={concurrencyInput} placeholder={String(derivedConcurrency)} onChange={(event) => setConcurrencyInput(event.target.value)} /></Field>
                        <Field label="Average job (minutes)" hint={`Default ${derivedDuration} from finished jobs`}><Input inputMode="decimal" type="number" min={0.5} step="1" value={serviceInput} placeholder={String(derivedDuration)} onChange={(event) => setServiceInput(event.target.value)} /></Field>
                        <Field label="Queue now" hint={`Default ${derivedQueue} currently queued`}><Input inputMode="numeric" type="number" min={0} step="1" value={queueInput} placeholder={String(derivedQueue)} onChange={(event) => setQueueInput(event.target.value)} /></Field>
                    </CardContent>
                </Card>
                <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
                    <Card>
                        <CardHeader><CardTitle className="text-base">Projected backlog · 8 hours</CardTitle><CardDescription>Queued plus running jobs, in a deterministic fluid model.</CardDescription></CardHeader>
                        <CardContent><QueueChart series={forecast.series} concurrency={effectiveConcurrency} /></CardContent>
                    </Card>
                    <Card>
                        <CardHeader><CardTitle className="text-base">At the end</CardTitle><CardDescription aria-live="polite">{forecast.saturated ? 'Arrivals exceed capacity: the queue keeps growing.' : 'Arrivals are within capacity.'}</CardDescription></CardHeader>
                        <CardContent className="grid gap-2">
                            <Stat label="Utilization" value={Number.isFinite(forecast.utilization) ? `${(forecast.utilization * 100).toFixed(0)}%` : '∞'} tone={forecast.saturated ? 'err' : forecast.utilization > 0.8 ? 'warn' : 'ok'} />
                            <Stat label="Peak queue" value={forecast.projectedPeakQueue.toFixed(1)} />
                            <Stat label="End queue" value={forecast.projectedEndQueue.toFixed(1)} />
                            <Stat label="Estimated wait" value={Number.isFinite(forecast.estimatedWaitMinutes) ? duration(forecast.estimatedWaitMinutes * 60_000) : '∞'} />
                        </CardContent>
                    </Card>
                </div>
                <p className="sr-only" aria-live="polite">
                    Forecast: {forecast.saturated ? 'saturated' : 'within capacity'}; peak queue {forecast.projectedPeakQueue.toFixed(1)} jobs; end queue {forecast.projectedEndQueue.toFixed(1)} jobs.
                </p>
            </section>
        </div>
    );
}
