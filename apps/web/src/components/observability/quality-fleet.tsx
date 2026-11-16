import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ActivityIcon, BugIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, ListSkeleton, Notice, SelectField, Stat, StatusBadge, toast } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------- shapes (the plain GET routes in quality-telemetry.controller.ts)

type HarnessGroup = {
    key: string;
    document: string;
    version: number | null;
    variant: string | null;
    jobs: number;
    finished: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    successRate: number;
    medianDurationMs: number | null;
    p95DurationMs: number | null;
    meanCostUsd: number | null;
    costedJobs: number;
};

type HarnessReport = {
    groups: HarnessGroup[];
    totals: Omit<HarnessGroup, 'key' | 'document' | 'version' | 'variant'>;
    window: { from: string | null; to: string | null };
};

type FailureTaxonomy = {
    total: number;
    groups: Array<{
        kind: string;
        count: number;
        share: number;
        repositories: Array<{ repository: string; count: number }>;
        reasons: Array<{ reason: string; count: number }>;
        recent: FailureExample[];
    }>;
    recent: FailureExample[];
    window: { from: string | null; to: string | null };
};

type FailureExample = {
    jobId: string;
    repository: string;
    role: string;
    at: string;
    reason: string;
    harness: string | null;
};

type ToolMatrix = {
    roles: string[];
    tools: Array<{ tool: string; total: number; errors: number; byRole: Record<string, number> }>;
    jobs: Array<{ jobId: string; role: string; total: number; errors: number; byTool: Record<string, number> }>;
    totalCalls: number;
    totalErrors: number;
};

type FlakyCheckReport = {
    available: boolean;
    reason: string | null;
    checks: Array<{
        name: string;
        runs: number;
        passes: number;
        fails: number;
        skips: number;
        flips: number;
        verdict: 'flaky' | 'repeated-failure' | 'single-failure' | 'stable' | 'skipped-only';
        confidence: 'high' | 'medium' | 'low';
        repositories: string[];
        recent: Array<{ jobId: string; repository: string; at: string; status: 'pass' | 'fail' | 'skipped' }>;
    }>;
    flakyCount: number;
    runs: number;
    window: { from: string | null; to: string | null };
};

type Envelope<T> = { days: number; repository: string; generatedAt: string; report: T };

const WINDOW_OPTIONS = [
    { value: '7', label: 'Last 7 days' },
    { value: '30', label: 'Last 30 days' },
    { value: '90', label: 'Last 90 days' },
];

const url = (path: string, days: string, repository: string): string => {
    const params = new URLSearchParams({ days });
    if (repository) params.set('repository', repository);
    return `${apiBaseUrl}/insights/quality/${path}?${params.toString()}`;
};

async function getJson<T>(path: string, days: string, repository: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(url(path, days, repository), { credentials: 'include', signal });
    if (!response.ok) throw new Error(`${path} failed (${response.status})`);
    return (await response.json()) as T;
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;
const money = (value: number | null): string => (value === null ? '—' : `$${value.toFixed(value < 0.01 ? 4 : 2)}`);
const duration = (value: number | null): string => {
    if (value === null) return '—';
    return value < 1000 ? `${Math.round(value)} ms` : value < 60_000 ? `${(value / 1000).toFixed(1)} s` : `${(value / 60_000).toFixed(1)} min`;
};
const moment = (value: string): string => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const heatClass = (value: number, max: number): string => {
    if (value <= 0) return 'text-muted-foreground';
    const share = value / Math.max(1, max);
    if (share >= 0.75) return 'bg-primary text-primary-foreground';
    if (share >= 0.5) return 'bg-primary/50 text-foreground';
    if (share >= 0.25) return 'bg-primary/25';
    return 'bg-primary/10';
};

const FLAKY_TONE = { flaky: 'err', 'repeated-failure': 'warn', 'single-failure': 'plain', stable: 'ok', 'skipped-only': 'plain' } as const;

/** Fleet reads for the quality page: harness performance, failure taxonomy, tool heatmap, flaky checks, CSV. */
export function QualityFleet({ repository, ready }: { repository: string; ready: boolean }) {
    const [days, setDays] = useState('30');
    const enabled = ready;
    const harness = useQuery({ queryKey: ['quality-fleet', 'harness', days, repository], queryFn: ({ signal }) => getJson<Envelope<HarnessReport>>('harness', days, repository, signal), enabled, refetchInterval: 60_000 });
    const failures = useQuery({ queryKey: ['quality-fleet', 'failures', days, repository], queryFn: ({ signal }) => getJson<Envelope<FailureTaxonomy>>('failures', days, repository, signal), enabled, refetchInterval: 60_000 });
    const tools = useQuery({ queryKey: ['quality-fleet', 'tools', days, repository], queryFn: ({ signal }) => getJson<Envelope<ToolMatrix>>('tools', days, repository, signal), enabled, refetchInterval: 60_000 });
    const flaky = useQuery({ queryKey: ['quality-fleet', 'flaky', days, repository], queryFn: ({ signal }) => getJson<Envelope<FlakyCheckReport>>('flaky-checks', days, repository, signal), enabled, refetchInterval: 60_000 });

    const [exporting, setExporting] = useState(false);
    const download = async () => {
        setExporting(true);
        try {
            const response = await fetch(url('metrics.csv', days, repository), { credentials: 'include' });
            if (!response.ok) throw new Error(`Export failed (${response.status})`);
            const href = URL.createObjectURL(await response.blob());
            const anchor = document.createElement('a');
            anchor.href = href;
            anchor.download = `quality-metrics-${days}d.csv`;
            anchor.click();
            URL.revokeObjectURL(href);
            toast.success('Metrics CSV downloaded.');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not export the metrics.');
        } finally {
            setExporting(false);
        }
    };

    const loadError = harness.error ?? failures.error ?? tools.error ?? flaky.error;
    const loading = harness.isPending || failures.isPending || tools.isPending || flaky.isPending;
    const report = harness.data?.report;
    const failureReport = failures.data?.report;
    const matrix = tools.data?.report;
    const flakeReport = flaky.data?.report;
    const jobTint = Math.max(1, ...(matrix?.tools.flatMap((tool) => Object.values(tool.byRole)) ?? [1]));

    return (
        <div className="grid gap-4">
            <div className="grid items-end gap-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
                <SelectField label="Window" value={days} options={WINDOW_OPTIONS} onChange={setDays} hint="Newest 2,000 jobs in the window." />
                <div className="flex flex-wrap items-center justify-end gap-2 pb-1">
                    <Button type="button" variant="outline" size="sm" disabled={!enabled || exporting} onClick={() => void download()}>
                        {exporting ? 'Exporting…' : 'Export metrics CSV'}
                    </Button>
                </div>
            </div>

            <Notice tone="info" title="Aggregates, not a re-run">
                Every number is derived from job rows, cost rows, `agent.span` tool events and recorded test-run checks. Success counts only decided runs
                (succeeded or failed); cancellations stay separate.
            </Notice>

            {!ready ? <Notice tone="info">Sign in as a member to read fleet quality.</Notice> : null}
            {loadError ? <Notice tone="err" title="Some fleet reads failed">{loadError.message}</Notice> : null}
            {enabled && loading ? <ListSkeleton rows={3} /> : null}

            {report ? (
                <section className="grid gap-3">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <Stat label="Jobs in window" value={report.totals.jobs} />
                        <Stat label="Success rate" value={percent(report.totals.successRate)} tone={report.totals.successRate >= 0.8 ? 'ok' : report.totals.successRate >= 0.5 ? 'warn' : 'err'} />
                        <Stat label="p95 duration" value={duration(report.totals.p95DurationMs)} />
                        <Stat label="Mean cost" value={money(report.totals.meanCostUsd)} tone={report.totals.meanCostUsd === null ? 'plain' : 'info'} />
                    </div>

                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2"><ActivityIcon className="size-4" />Harness performance</CardTitle>
                            <CardDescription>Jobs grouped by the harness document and version each one recorded. Cost is the mean over priced jobs (`—` when none was priced).</CardDescription>
                        </CardHeader>
                        <CardContent>
                            {!report.groups.length ? (
                                <EmptyState icon={<ActivityIcon />} title="No job in this window">Pick another repository or a wider window.</EmptyState>
                            ) : (
                                <div className="overflow-x-auto rounded-md border">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>Harness</TableHead>
                                                <TableHead className="text-right">Jobs</TableHead>
                                                <TableHead className="text-right">Success</TableHead>
                                                <TableHead className="text-right">Median</TableHead>
                                                <TableHead className="text-right">p95</TableHead>
                                                <TableHead className="text-right">Mean cost</TableHead>
                                                <TableHead className="text-right">Cancelled</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {report.groups.map((group) => (
                                                <TableRow key={group.key}>
                                                    <TableCell className="max-w-[22rem] break-words font-mono text-xs">
                                                        {group.document}{group.version === null ? '' : `@${group.version}`}{group.variant ? ` (${group.variant})` : ''}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">{group.jobs}</TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        <span className={cn(group.successRate < 0.5 && 'text-destructive')}>{percent(group.successRate)}</span>
                                                        <span className="ml-1 text-xs text-muted-foreground">({group.succeeded}/{group.succeeded + group.failed})</span>
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">{duration(group.medianDurationMs)}</TableCell>
                                                    <TableCell className="text-right tabular-nums">{duration(group.p95DurationMs)}</TableCell>
                                                    <TableCell className="text-right tabular-nums">{money(group.meanCostUsd)}</TableCell>
                                                    <TableCell className="text-right tabular-nums">{group.cancelled}</TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </section>
            ) : null}

            {failureReport ? (
                <Card>
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2"><BugIcon className="size-4" />Failure taxonomy</CardTitle>
                        <CardDescription>{failureReport.total} failed or timed-out job{failureReport.total === 1 ? '' : 's'}; grouped by failure kind, with the reasons that repeated.</CardDescription>
                    </CardHeader>
                    <CardContent>
                        {!failureReport.groups.length ? (
                            <EmptyState icon={<BugIcon />} title="No failure recorded">Nothing failed in this window for the chosen repository.</EmptyState>
                        ) : (
                            <div className="overflow-x-auto rounded-md border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Kind</TableHead>
                                            <TableHead className="text-right">Jobs</TableHead>
                                            <TableHead className="text-right">Share</TableHead>
                                            <TableHead>Top repositories</TableHead>
                                            <TableHead>Newest example</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {failureReport.groups.map((group) => (
                                            <TableRow key={group.kind}>
                                                <TableCell className="font-mono text-xs">{group.kind}</TableCell>
                                                <TableCell className="text-right tabular-nums">{group.count}</TableCell>
                                                <TableCell className="text-right tabular-nums">{percent(group.share)}</TableCell>
                                                <TableCell className="max-w-[18rem] text-xs">
                                                    {group.repositories.map((entry) => `${entry.repository} (${entry.count})`).join(' · ')}
                                                </TableCell>
                                                <TableCell className="max-w-[30rem] text-xs text-muted-foreground">
                                                    {group.recent[0] ? (
                                                        <details>
                                                            <summary className="cursor-pointer">{group.recent[0].reason}</summary>
                                                            <div className="mt-1 grid gap-1">
                                                                {group.reasons.map((reason) => <span key={reason.reason}>{reason.count}× {reason.reason}</span>)}
                                                                {group.recent.map((example) => (
                                                                    <span key={`${example.jobId}:${example.at}`}>{moment(example.at)} · {example.repository} · {example.harness ?? 'no harness tag'}</span>
                                                                ))}
                                                            </div>
                                                        </details>
                                                    ) : '—'}
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                    </CardContent>
                </Card>
            ) : null}

            {matrix ? (
                <Card>
                    <CardHeader>
                        <CardTitle>Tool usage heatmap</CardTitle>
                        <CardDescription>{matrix.totalCalls} tool calls from `agent.span` and tool events; {matrix.totalErrors} errored. Rows are tools, columns are roles.</CardDescription>
                    </CardHeader>
                    <CardContent>
                        {!matrix.tools.length ? (
                            <EmptyState icon={<ActivityIcon />} title="No tool call recorded">The window has no span or tool event for these jobs.</EmptyState>
                        ) : (
                            <div className="overflow-x-auto rounded-md border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Tool</TableHead>
                                            {matrix.roles.map((role) => <TableHead key={role} className="text-right">{role}</TableHead>)}
                                            <TableHead className="text-right">Total</TableHead>
                                            <TableHead className="text-right">Errors</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {matrix.tools.map((tool) => (
                                            <TableRow key={tool.tool}>
                                                <TableCell className="font-mono text-xs">{tool.tool}</TableCell>
                                                {matrix.roles.map((role) => {
                                                    const value = tool.byRole[role] ?? 0;
                                                    return (
                                                        <TableCell key={role} className={cn('text-right tabular-nums', heatClass(value, jobTint))}>{value || ''}</TableCell>
                                                    );
                                                })}
                                                <TableCell className="text-right font-medium tabular-nums">{tool.total}</TableCell>
                                                <TableCell className={cn('text-right tabular-nums', tool.errors > 0 && 'text-destructive')}>{tool.errors}</TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                        {matrix.jobs.length ? (
                            <details className="mt-3 text-xs text-muted-foreground">
                                <summary className="cursor-pointer select-none">Per-job call counts ({matrix.jobs.length} jobs)</summary>
                                <div className="mt-2 grid gap-1 sm:grid-cols-2">
                                    {matrix.jobs.slice(0, 20).map((job) => (
                                        <div key={job.jobId} className="flex justify-between gap-2 rounded border px-2 py-1">
                                            <span className="truncate font-mono">{job.jobId.slice(0, 8)} · {job.role}</span>
                                            <span className="shrink-0 tabular-nums">{job.total} calls{job.errors ? ` · ${job.errors} err` : ''}</span>
                                        </div>
                                    ))}
                                </div>
                                {matrix.jobs.length > 20 ? <p className="mt-1">Showing the 20 busiest of {matrix.jobs.length} jobs.</p> : null}
                            </details>
                        ) : null}
                    </CardContent>
                </Card>
            ) : null}

            {flakeReport ? (
                <Card>
                    <CardHeader>
                        <CardTitle>Flaky checks across runs</CardTitle>
                        <CardDescription>
                            The same named check compared across recorded test runs. Flaky = it passed and failed and flipped at least once; failing every time is a repeated failure, not a flake.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        {!flakeReport.available ? (
                            <Notice tone="warn" title="Flaky check detection unavailable">{flakeReport.reason}</Notice>
                        ) : (
                            <>
                                <div className="mb-3 grid gap-3 sm:grid-cols-3">
                                    <Stat label="Test runs" value={flakeReport.runs} />
                                    <Stat label="Flaky checks" value={flakeReport.flakyCount} tone={flakeReport.flakyCount ? 'err' : 'ok'} />
                                    <Stat label="Checks compared" value={flakeReport.checks.length} />
                                </div>
                                <div className="overflow-x-auto rounded-md border">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>Check</TableHead>
                                                <TableHead className="text-right">Runs</TableHead>
                                                <TableHead className="text-right">Pass</TableHead>
                                                <TableHead className="text-right">Fail</TableHead>
                                                <TableHead className="text-right">Flips</TableHead>
                                                <TableHead>Verdict</TableHead>
                                                <TableHead>Confidence</TableHead>
                                                <TableHead>Repositories</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {flakeReport.checks.map((check) => (
                                                <TableRow key={check.name}>
                                                    <TableCell className="max-w-[28rem] break-words text-xs">
                                                        <details>
                                                            <summary className="cursor-pointer font-mono">{check.name}</summary>
                                                            <div className="mt-1 grid gap-1">
                                                                {check.recent.map((outcome) => (
                                                                    <span key={`${outcome.jobId}:${outcome.at}`}>{moment(outcome.at)} · {outcome.repository} · {outcome.status}</span>
                                                                ))}
                                                            </div>
                                                        </details>
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">{check.runs}</TableCell>
                                                    <TableCell className="text-right tabular-nums">{check.passes}</TableCell>
                                                    <TableCell className={cn('text-right tabular-nums', check.fails > 0 && 'text-destructive')}>{check.fails}</TableCell>
                                                    <TableCell className="text-right tabular-nums">{check.flips}</TableCell>
                                                    <TableCell><StatusBadge tone={FLAKY_TONE[check.verdict]}>{check.verdict}</StatusBadge></TableCell>
                                                    <TableCell><StatusBadge tone={check.confidence === 'high' ? 'ok' : check.confidence === 'medium' ? 'warn' : 'plain'}>{check.confidence}</StatusBadge></TableCell>
                                                    <TableCell className="max-w-[16rem] truncate text-xs text-muted-foreground">{check.repositories.join(', ')}</TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            </>
                        )}
                    </CardContent>
                </Card>
            ) : null}
        </div>
    );
}
