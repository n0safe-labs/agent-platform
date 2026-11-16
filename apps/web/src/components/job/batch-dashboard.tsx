import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { DownloadIcon, GitCompareArrowsIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { client } from '@/lib/api';
import { aggregateJobs, batchCsv, type CostMap } from '@/lib/job-batch';
import { duration } from '@/lib/format';
import type { JobListRow } from '@/lib/job-list';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';

const money = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);

type BatchCosts = { costs: CostMap; missing: number };

/**
 * The aggregate of a multi-job selection: success over finished runs, average and median duration, recorded cost, the
 * failures several runs share, links to each job, and the same rows as CSV. Only shown once two jobs are selected.
 */
export function BatchDashboard({ rows, selected }: { rows: JobListRow[]; selected: string[] }) {
    const chosen = rows.filter((row) => selected.includes(row.id)).slice(0, 50);
    const ids = chosen.map((row) => row.id).sort();
    const costs = useQuery<BatchCosts>({
        queryKey: ['job-batch-costs', ids],
        enabled: ids.length > 0,
        staleTime: 60_000,
        queryFn: async () => {
            const entries = await Promise.all(
                ids.map(async (id) => {
                    try {
                        const cost = await client.costs.job({ jobId: id });
                        return [id, cost?.priced ? cost.costUsd : null] as const;
                    } catch {
                        return [id, null] as const;
                    }
                }),
            );
            const map = Object.fromEntries(entries) as CostMap;
            return { costs: map, missing: entries.filter(([, value]) => value === null).length };
        },
    });
    if (chosen.length < 2) return null;

    const costMap = costs.data?.costs ?? {};
    const aggregate = aggregateJobs(chosen, costMap);
    const exportCsv = () => {
        const origin = typeof window === 'undefined' ? '' : window.location.origin;
        const blob = new Blob(['\uFEFF', batchCsv(chosen, costMap, origin)], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `jobs-batch-${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    return (
        <section className="mb-3 grid gap-3 rounded-md border bg-muted/20 p-3" aria-label="Batch dashboard">
            <div className="flex flex-wrap items-center gap-2">
                <GitCompareArrowsIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Batch · {aggregate.total} jobs</h3>
                {aggregate.running ? <Badge variant="outline" className="font-normal">{aggregate.running} still running</Badge> : null}
                <Button size="xs" variant="outline" className="ml-auto" onClick={exportCsv} disabled={!chosen.length}>
                    <DownloadIcon />CSV
                </Button>
            </div>

            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-md border bg-card px-2.5 py-2">
                    <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Success</dt>
                    <dd className="text-lg font-semibold tabular-nums">{aggregate.finished ? `${Math.round(aggregate.successRate * 100)}%` : '—'}</dd>
                    <dd className="text-[11px] text-muted-foreground">{aggregate.succeeded} of {aggregate.finished} finished</dd>
                </div>
                <div className="rounded-md border bg-card px-2.5 py-2">
                    <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Average time</dt>
                    <dd className="text-lg font-semibold tabular-nums">{aggregate.averageDurationMs !== null ? duration(aggregate.averageDurationMs) : '—'}</dd>
                    <dd className="text-[11px] text-muted-foreground">median {aggregate.medianDurationMs !== null ? duration(aggregate.medianDurationMs) : '—'}</dd>
                </div>
                <div className="rounded-md border bg-card px-2.5 py-2">
                    <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Recorded cost</dt>
                    <dd className="text-lg font-semibold tabular-nums">{aggregate.pricedJobs ? money(aggregate.totalCostUsd) : '—'}</dd>
                    <dd className="text-[11px] text-muted-foreground">{aggregate.pricedJobs} priced · {aggregate.unpricedJobs} unpriced</dd>
                </div>
                <div className="rounded-md border bg-card px-2.5 py-2">
                    <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Failures</dt>
                    <dd className="text-lg font-semibold tabular-nums">{aggregate.failed}</dd>
                    <dd className="text-[11px] text-muted-foreground">{aggregate.commonFailures.length} kind{aggregate.commonFailures.length === 1 ? '' : 's'}</dd>
                </div>
            </dl>

            {aggregate.commonFailures.length ? (
                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="flex items-center gap-1 text-xs text-muted-foreground"><TriangleAlertIcon className="size-3.5" />Common</span>
                    {aggregate.commonFailures.slice(0, 6).map((failure) => (
                        <Badge key={failure.key} variant="outline" className="border-destructive/40 font-normal text-destructive">{failure.label} ×{failure.count}</Badge>
                    ))}
                </div>
            ) : null}

            <ul className="grid gap-1 text-sm">
                {chosen.map((row) => (
                    <li key={row.id} className="flex min-w-0 items-center gap-2">
                        <Link to="/jobs/$jobId" params={{ jobId: row.id }} className="min-w-0 flex-1 truncate hover:underline" title={row.issueTitle ?? row.sourceRef}>
                            {row.issueTitle ?? row.sourceRef}
                        </Link>
                        <span className="shrink-0 text-xs text-muted-foreground">{row.state.replace(/_/g, ' ')}</span>
                        <span className="w-20 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{costMap[row.id] !== null && costMap[row.id] !== undefined ? money(costMap[row.id]!) : '—'}</span>
                    </li>
                ))}
            </ul>
            {costs.isLoading ? <p className="text-[11px] text-muted-foreground">Loading recorded costs…</p> : costs.isError ? <p className="text-[11px] text-destructive">Costs could not be loaded; the other numbers still hold.</p> : null}
        </section>
    );
}
