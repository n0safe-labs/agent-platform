import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { duration } from '@/lib/format';
import { formatUsd } from '@/lib/observability';
import type { BudgetWarning, Chargeback, ModelSuggestion, QueueWait, WasteFinding } from '@/lib/capacity';
import type { CapacitySnapshot } from '@/components/capacity/snapshot';

const Unknown = () => <span className="italic text-muted-foreground">Unknown</span>;
const unknownFlag = (row: { unknown: string[] }, dimension: string) => row.unknown.includes(dimension);

/** Compact queue/active table: same numbers as the CSV, one line per project. */
export function SnapshotTable({ snapshot }: { snapshot: CapacitySnapshot }) {
    if (!snapshot.rows.length) return <p className="text-sm text-muted-foreground">No jobs in the recent window.</p>;
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <caption className="sr-only">Active and queued jobs per project. The CSV export contains the same rows and the totals.</caption>
                <thead>
                    <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                        <th scope="col" className="py-2 pr-3 font-medium">Project</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Active</th>
                        <th scope="col" className="py-2 text-right font-medium">Queued</th>
                    </tr>
                </thead>
                <tbody>
                    {snapshot.rows.map((row) => (
                        <tr key={row.project} className="border-b last:border-0">
                            <th scope="row" className="py-2 pr-3 text-left font-normal">
                                <span className="block max-w-52 truncate" title={row.project}>{row.project}</span>
                                <span className="mt-1 flex items-center gap-2" title={`${(row.share * 100).toFixed(0)}% of active and queued work${row.waiting ? ` · ${row.waiting} waiting for input` : ''}`}>
                                    <span className="h-1 w-24 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                                        <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, row.share * 100)}%` }} />
                                    </span>
                                    <span className="text-xs tabular-nums text-muted-foreground">{(row.share * 100).toFixed(0)}%{row.waiting ? ` · ${row.waiting} waiting` : ''}</span>
                                </span>
                            </th>
                            <td className="py-2 pr-3 text-right align-top tabular-nums">{row.active}</td>
                            <td className="py-2 text-right align-top tabular-nums">{row.queued}</td>
                        </tr>
                    ))}
                </tbody>
                <tfoot>
                    <tr className="text-xs text-muted-foreground">
                        <th scope="row" className="py-2 pr-3 text-left font-medium">Total</th>
                        <td className="py-2 pr-3 text-right tabular-nums">{snapshot.totals.active}</td>
                        <td className="py-2 text-right tabular-nums">{snapshot.totals.queued}</td>
                    </tr>
                </tfoot>
            </table>
        </div>
    );
}

/** Observed queue wait (creation to start) per project; blank when no job has started yet. */
export function QueueWaitTable({ rows }: { rows: ReadonlyArray<QueueWait> }) {
    if (!rows.length) return <p className="text-sm text-muted-foreground">No started jobs in the window, so there is no observed wait to estimate from.</p>;
    return (
        <div className="overflow-x-auto">
            <table className="w-full min-w-80 text-sm">
                <caption className="sr-only">Observed queue wait per project</caption>
                <thead>
                    <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                        <th scope="col" className="py-2 pr-3 font-medium">Project</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Samples</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Median</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">p90</th>
                        <th scope="col" className="py-2 text-right font-medium">Longest</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.project} className="border-b last:border-0">
                            <th scope="row" className="max-w-52 truncate py-2 pr-3 text-left font-normal" title={row.project}>{row.project}</th>
                            <td className="py-2 pr-3 text-right tabular-nums">{row.samples}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{duration(row.medianMs)}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{duration(row.p90Ms)}</td>
                            <td className="py-2 text-right tabular-nums">{duration(row.maxMs)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export function ChargebackTable({ data, currency }: { data: Chargeback; currency: string }) {
    if (!data.rows.length) return <p className="text-sm text-muted-foreground">No jobs in the recent window to attribute.</p>;
    return (
        <div className="grid gap-2">
            <div className="overflow-x-auto">
                <table className="w-full min-w-[52rem] text-sm">
                    <caption className="sr-only">Chargeback by project, model, trigger and actor. Unknown means the job did not carry that field; unpriced means no cost row was available.</caption>
                    <thead>
                        <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                            <th scope="col" className="py-2 pr-3 font-medium">Project</th>
                            <th scope="col" className="py-2 pr-3 font-medium">Model</th>
                            <th scope="col" className="py-2 pr-3 font-medium">Trigger</th>
                            <th scope="col" className="py-2 pr-3 font-medium">Actor</th>
                            <th scope="col" className="py-2 pr-3 text-right font-medium">Jobs</th>
                            <th scope="col" className="py-2 pr-3 text-right font-medium">Known cost</th>
                            <th scope="col" className="py-2 text-right font-medium">Unpriced</th>
                        </tr>
                    </thead>
                    <tbody>
                        {data.rows.map((row, index) => (
                            <tr key={`${row.project}\u0000${row.model}\u0000${row.trigger}\u0000${row.actor}\u0000${index}`} className="border-b last:border-0">
                                <th scope="row" className="max-w-52 truncate py-2 pr-3 text-left font-normal" title={row.project}>{unknownFlag(row, 'project') ? <Unknown /> : row.project}</th>
                                <td className="max-w-40 truncate py-2 pr-3" title={row.model}>{unknownFlag(row, 'model') ? <Unknown /> : row.model}</td>
                                <td className="py-2 pr-3">{unknownFlag(row, 'trigger') ? <Unknown /> : row.trigger}</td>
                                <td className="max-w-40 truncate py-2 pr-3" title={row.actor}>{unknownFlag(row, 'actor') ? <Unknown /> : row.actor}</td>
                                <td className="py-2 pr-3 text-right tabular-nums">{row.jobs}</td>
                                <td className="py-2 pr-3 text-right tabular-nums">{row.knownCostUsd > 0 ? formatUsd(row.knownCostUsd, currency) : '—'}</td>
                                <td className="py-2 text-right tabular-nums">{row.unpricedJobs || '—'}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-muted-foreground">
                {data.totals.jobs} jobs · {formatUsd(data.totals.knownCostUsd, currency)} known · {data.totals.unpricedJobs} job{data.totals.unpricedJobs === 1 ? '' : 's'} with no cost row.
            </p>
        </div>
    );
}

export function BudgetWarnings({ warnings, budgetsConfigured, currency = 'USD' }: { warnings: ReadonlyArray<BudgetWarning>; budgetsConfigured: boolean; currency?: string }) {
    if (!warnings.length) {
        return <p className="text-sm text-muted-foreground">{budgetsConfigured ? 'No project is near its budget.' : 'No budgets configured yet. Set them in Settings to get warnings here.'}</p>;
    }
    return (
        <ul className="grid gap-2" aria-label="Budget warnings">
            {warnings.map((warning) => (
                <li key={warning.scope} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
                    <span className="min-w-0 truncate font-medium" title={warning.scope}>{warning.scope}</span>
                    <span className="flex items-center gap-2 tabular-nums">
                        <span>{formatUsd(warning.spentUsd, currency)} of {formatUsd(warning.budgetUsd, currency)}</span>
                        <Badge variant="outline" className={warning.state === 'over' ? 'border-transparent bg-destructive/15 text-destructive' : 'border-transparent bg-warning/15 text-warning'}>
                            {warning.state === 'over' ? 'Over' : 'Near'} {warning.percent.toFixed(0)}%
                        </Badge>
                    </span>
                </li>
            ))}
        </ul>
    );
}

export function OptimizerTable({ suggestions, currency }: { suggestions: ReadonlyArray<ModelSuggestion>; currency: string }) {
    if (!suggestions.length) return <p className="text-sm text-muted-foreground">No cheaper exact model found in the configured prices for the observed token volumes.</p>;
    return (
        <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
                <caption className="sr-only">Estimator-only model price suggestions. Estimated costs assume the observed token volume and the stated input share.</caption>
                <thead>
                    <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                        <th scope="col" className="py-2 pr-3 font-medium">Observed model</th>
                        <th scope="col" className="py-2 pr-3 font-medium">Cheaper option</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Observed cost</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Estimated</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Saving</th>
                        <th scope="col" className="py-2 font-medium">Basis</th>
                    </tr>
                </thead>
                <tbody>
                    {suggestions.map((suggestion) => (
                        <tr key={`${suggestion.fromProvider}\u0000${suggestion.fromModel}\u0000${suggestion.toModel}`} className="border-b last:border-0">
                            <td className="max-w-40 truncate py-2 pr-3" title={`${suggestion.fromProvider} ${suggestion.fromModel}`}>{suggestion.fromModel}</td>
                            <td className="py-2 pr-3 font-medium">{suggestion.toModel}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{formatUsd(suggestion.observedCostUsd, currency)}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{formatUsd(suggestion.estimatedCostUsd, currency)}</td>
                            <td className="py-2 pr-3 text-right tabular-nums text-success">{formatUsd(suggestion.savingsUsd, currency)} ({(suggestion.savingsPercent * 100).toFixed(0)}%)</td>
                            <td className="py-2 text-xs text-muted-foreground">{suggestion.basis}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

const WASTE_TONE: Record<WasteFinding['kind'], string> = {
    'repeated-read': 'border-transparent bg-warning/15 text-warning',
    'repeated-tool': 'border-transparent bg-warning/15 text-warning',
    'redundant-tests': 'border-transparent bg-destructive/15 text-destructive',
};

export function WasteList({ findings }: { findings: ReadonlyArray<WasteFinding> }) {
    if (!findings.length) return <p className="text-sm text-muted-foreground">No repeated reads, identical tool calls or repeated test runs in the loaded events.</p>;
    return (
        <ul className="grid gap-2" aria-label="Waste findings">
            {findings.map((finding) => (
                <li key={`${finding.kind}\u0000${finding.target}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
                    <span className="min-w-0">
                        <Badge variant="outline" className={WASTE_TONE[finding.kind]}>{finding.kind.replace(/-/g, ' ')}</Badge>
                        <span className="ml-2 break-words">{finding.label}</span>
                    </span>
                    <span className="text-xs tabular-nums text-muted-foreground">{finding.extraCalls} avoidable call{finding.extraCalls === 1 ? '' : 's'}</span>
                </li>
            ))}
        </ul>
    );
}
