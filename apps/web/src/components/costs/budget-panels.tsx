import type { AllocationRow, BudgetAlert, BudgetView } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { EmptyState, Notice, StatusBadge, type Tone } from '@/components/app/kit';
import { downloadTextFile } from '@/components/assistant/download';
import { formatUsd } from '@/lib/observability';

const toneOf = (state: BudgetView['state']): Tone => (state === 'over' ? 'err' : state === 'warn' ? 'warn' : 'ok');
const percentLabel = (value: number | null) => (value === null ? 'no limit' : `${value.toFixed(0)}%`);
const scopeOf = (view: BudgetView) => (view.scope === 'global' ? 'Everything' : view.scope);

export function BudgetGauge({ view }: { view: BudgetView }) {
    const width = view.percent === null ? 0 : Math.min(100, view.percent);
    const bar = view.state === 'over' ? 'bg-destructive' : view.state === 'warn' ? 'bg-warning' : 'bg-primary';
    return (
        <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate font-medium" title={view.scope}>{scopeOf(view)}</span>
                <span className="flex items-center gap-2 tabular-nums text-muted-foreground">
                    <span>{formatUsd(view.spentUsd, view.currency)}{view.monthlyUsd !== null ? ` of ${formatUsd(view.monthlyUsd, view.currency)}` : ''}</span>
                    <StatusBadge tone={toneOf(view.state)}>{percentLabel(view.percent)}</StatusBadge>
                </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent ?? 0} aria-label={`${scopeOf(view)} budget`}>
                <div className={`h-full ${bar}`} style={{ width: `${width}%` }} />
            </div>
            <p className="text-xs text-muted-foreground">
                Projected {formatUsd(view.projectedUsd, view.currency)} this month
                {view.monthlyUsd === null ? ' · no hard budget' : ` · soft ${view.softUsd === null ? 'none' : formatUsd(view.softUsd, view.currency)}`}
                {` · ${view.action}`}
            </p>
        </div>
    );
}

export function BudgetAlerts({ alerts }: { alerts: ReadonlyArray<BudgetAlert> }) {
    if (!alerts.length) return <p className="text-sm text-muted-foreground">No budget threshold has been reached this month.</p>;
    return (
        <ul className="grid gap-2" aria-label="Budget alerts">
            {alerts.map((alert) => (
                <li key={alert.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
                    <span className="min-w-0 truncate" title={alert.scope}>{alert.scope}</span>
                    <span className="flex items-center gap-2 tabular-nums text-muted-foreground">
                        <span>{alert.month}</span>
                        <Badge variant="outline" className={alert.kind === 'exceeded' ? 'border-transparent bg-destructive/15 text-destructive' : 'border-transparent bg-warning/15 text-warning'}>
                            {alert.kind === 'exceeded' ? 'Over' : `${alert.level}%`}
                        </Badge>
                    </span>
                </li>
            ))}
        </ul>
    );
}

export interface AllocationTableProps {
    rows: ReadonlyArray<AllocationRow>;
    currency: string;
}

export function AllocationTable({ rows, currency }: AllocationTableProps) {
    if (!rows.length) return <EmptyState title="No spend to allocate">No job recorded a cost in this period. Jobs that report no tokens never appear here.</EmptyState>;
    return (
        <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-sm">
                <thead>
                    <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                        <th scope="col" className="py-2 pr-3 text-left font-medium">Project</th>
                        <th scope="col" className="py-2 pr-3 text-left font-medium">Harness</th>
                        <th scope="col" className="py-2 pr-3 text-left font-medium">Model</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Jobs</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Tokens</th>
                        <th scope="col" className="py-2 pr-3 text-right font-medium">Cost</th>
                        <th scope="col" className="py-2 text-right font-medium">Budget</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={`${row.scope}\u0000${row.harness}\u0000${row.model}`} className="border-b last:border-0">
                            <th scope="row" className="max-w-52 truncate py-2 pr-3 text-left font-normal" title={row.scope}>{row.scope}</th>
                            <td className="max-w-36 truncate py-2 pr-3" title={row.harness}>{row.harness}</td>
                            <td className="max-w-40 truncate py-2 pr-3" title={row.model}>{row.model || '—'}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{row.jobs}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{row.tokens.toLocaleString()}</td>
                            <td className="py-2 pr-3 text-right tabular-nums" title={row.priced ? undefined : 'Some jobs in this group have no known price'}>
                                {row.costUsd !== null ? formatUsd(row.costUsd, currency) : <span className="text-muted-foreground" title="No price is known for this model">no price</span>}
                                {row.costUsd !== null && !row.priced ? <span className="ml-1 text-xs text-warning">partial</span> : null}
                            </td>
                            <td className="py-2 text-right">
                                <StatusBadge tone={toneOf(row.state)}>{row.budgetUsd === null ? 'none' : percentLabel(row.percent)}</StatusBadge>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

const csvCell = (value: string | number | boolean | null): string => {
    const text = value === null ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export function allocationCsv(rows: ReadonlyArray<AllocationRow>, currency: string): string {
    const header = ['project', 'harness', 'model', 'jobs', 'input_tokens', 'output_tokens', 'tokens', 'cost', 'currency', 'priced', 'budget', 'percent', 'budget_state'];
    const lines = rows.map((row) => [row.scope, row.harness, row.model, row.jobs, row.inputTokens, row.outputTokens, row.tokens, row.costUsd, currency, row.priced, row.budgetUsd, row.percent, row.state].map(csvCell).join(','));
    return [header.join(','), ...lines].join('\n');
}

export function AllocationExport({ rows, currency }: { rows: ReadonlyArray<AllocationRow>; currency: string }) {
    return (
        <Button type="button" variant="outline" size="sm" disabled={!rows.length} onClick={() => downloadTextFile(`cost-allocation-${new Date().toISOString().slice(0, 10)}.csv`, allocationCsv(rows, currency), 'text/csv;charset=utf-8')}>
            Export CSV
        </Button>
    );
}

export function PricingHonesty({ missing, unpricedJobs, currency }: { missing: ReadonlyArray<{ provider: string; model: string; tokens: number }>; unpricedJobs: number; currency: string }) {
    if (!missing.length && !unpricedJobs) return null;
    return (
        <Notice tone="warn" title="Some spend is unknown, not zero">
            {unpricedJobs} job{unpricedJobs === 1 ? '' : 's'} reported tokens but no price is known for {missing.length} model{missing.length === 1 ? '' : 's'}
            {missing.length ? ` (${missing.slice(0, 4).map((entry) => `${entry.provider}/${entry.model || 'unknown'}`).join(', ')}${missing.length > 4 ? ', …' : ''})` : ''}. Their cost is left out of the totals; add prices in Settings → Budgets, in {currency}.
        </Notice>
    );
}

/** Strings in, numbers out: an empty or unreadable field means "no limit". */
export const draftNumber = (raw: string): number | null => {
    const value = Number(raw.trim());
    return raw.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : null;
};
