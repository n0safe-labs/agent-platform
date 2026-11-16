import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import type { BudgetAction } from '@agent-platform/api-contracts';
import { GaugeIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, Field, ListSkeleton, LoadingButton, PageHeader, SelectField, Stat, TextField, toast } from '@/components/app/kit';
import { AllocationExport, AllocationTable, BudgetAlerts, BudgetGauge, PricingHonesty, draftNumber } from '@/components/costs/budget-panels';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatUsd } from '@/lib/observability';

export const Route = createFileRoute('/costs')({
    head: () => ({ meta: [{ title: 'Costs & budgets · Agent Platform' }] }),
    component: CostsPage,
});

const ACTIONS: Array<{ value: BudgetAction; label: string }> = [
    { value: 'notify', label: 'Notify only' },
    { value: 'block', label: 'Pause new jobs' },
    { value: 'cancel', label: 'Cancel running jobs' },
];

const PERIODS = [
    { value: 'month', label: 'This month' },
    { value: 'today', label: 'Today' },
    { value: 'week', label: 'Last 7 days' },
    { value: '30d', label: 'Last 30 days' },
] as const;

interface Draft {
    monthlyUsd: string;
    softUsd: string;
    perJobUsd: string;
    action: BudgetAction;
    modelLimits: string;
}

const EMPTY: Draft = { monthlyUsd: '', softUsd: '', perJobUsd: '', action: 'notify', modelLimits: '' };

function CostsPage() {
    const [mounted, setMounted] = useState(false);
    const [scope, setScope] = useState('global');
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const [period, setPeriod] = useState<'today' | 'week' | 'month' | '30d'>('month');
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const ready = mounted && isMember;

    const overview = useQuery({ ...orpc.costs.overview.queryOptions({ input: { period: 'month' } }), enabled: ready, refetchInterval: 60_000 });
    const budgets = useQuery({ ...orpc.costs.budgets.queryOptions({ input: {} }), enabled: ready, refetchInterval: 60_000 });
    const alerts = useQuery({ ...orpc.costs.alerts.queryOptions({ input: { limit: 50 } }), enabled: ready, refetchInterval: 60_000 });
    const allocation = useQuery({ ...orpc.costs.allocation.queryOptions({ input: { period } }), enabled: ready, refetchInterval: 60_000 });

    const views = budgets.data?.views ?? [];
    const currency = budgets.data?.currency ?? overview.data?.currency ?? 'USD';
    const view = views.find((entry) => entry.scope === scope) ?? null;
    const viewSignature = view
        ? [view.scope, view.monthlyUsd, view.softUsd, view.perJobUsd, view.action, view.modelLimits.map((limit) => `${limit.model}=${limit.usd}`).join(',')].join('|')
        : '';

    useEffect(() => {
        if (!view) {
            setDraft(EMPTY);
            return;
        }
        setDraft({
            monthlyUsd: view.monthlyUsd === null ? '' : String(view.monthlyUsd),
            softUsd: view.softUsd === null ? '' : String(view.softUsd),
            perJobUsd: view.perJobUsd === null ? '' : String(view.perJobUsd),
            action: view.action,
            modelLimits: view.modelLimits.map((limit) => `${limit.model}=${limit.usd}`).join('\n'),
        });
    }, [viewSignature]);

    const refresh = () => invalidateRouters(queryClient, 'costs');
    const onError = (error: Error) => toast.error(error.message);
    const save = useMutation({
        mutationFn: () =>
            orpc.costs.setBudget.call({
                scope,
                monthlyUsd: draftNumber(draft.monthlyUsd),
                softUsd: draftNumber(draft.softUsd),
                perJobUsd: draftNumber(draft.perJobUsd),
                action: draft.action,
                modelLimits: draft.modelLimits.split('\n').map((line) => line.trim()).filter(Boolean),
            }),
        onSuccess: () => {
            toast.success('Budget saved');
            void refresh();
        },
        onError,
    });
    const reset = useMutation({
        mutationFn: () => orpc.costs.resetBudget.call({ scope }),
        onSuccess: () => {
            toast.success('Budget removed');
            void refresh();
        },
        onError,
    });

    if (!mounted) return <ListSkeleton rows={6} />;
    if (!isMember) return <EmptyState title="Costs are for members">Sign in with an account that can see this workspace.</EmptyState>;

    const month = overview.data?.month;
    const projects = overview.data?.byProject ?? [];
    const scopeOptions = [...new Set(['global', ...views.map((entry) => entry.scope), ...projects.map((entry) => entry.scope)])].map((value) => ({ value, label: value === 'global' ? 'Everything (global)' : value }));

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Costs & budgets"
                description="What agents spent, what they are projected to spend this month, and the limits that stop a runaway run. A model without a price shows as unpriced, never as zero."
            />

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Spent this month" value={overview.isLoading ? '…' : formatUsd(month?.spentUsd ?? 0, currency)} />
                <Stat label={`Projected (${month?.daysElapsed ?? 0}/${month?.daysInMonth ?? 0} days)`} value={overview.isLoading ? '…' : formatUsd(month?.projectedUsd ?? 0, currency)} />
                <Stat label="Jobs this month" value={month?.byHarness.reduce((total, entry) => total + entry.jobs, 0) ?? 0} />
                <Stat label="Unpriced jobs" value={overview.data?.totals.unpricedJobs ?? 0} tone={(overview.data?.totals.unpricedJobs ?? 0) > 0 ? 'warn' : 'plain'} />
            </div>

            <PricingHonesty missing={overview.data?.missingPrices ?? []} unpricedJobs={overview.data?.totals.unpricedJobs ?? 0} currency={currency} />

            <div className="grid gap-4 lg:grid-cols-3">
                <Card className="lg:col-span-2">
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2 text-base"><GaugeIcon className="size-4" aria-hidden="true" /> Budgets</CardTitle>
                        <CardDescription>Month to date. Warnings at 50% and 80%, hard limit at 100%.</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-4">
                        {budgets.isLoading ? <ListSkeleton rows={3} /> : views.length ? views.map((entry) => <BudgetGauge key={entry.scope} view={entry} />) : <EmptyState title="No budget configured">Set a monthly limit for the whole workspace or one project.</EmptyState>}
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Alerts this month</CardTitle>
                        <CardDescription>Each threshold is recorded once per scope and month.</CardDescription>
                    </CardHeader>
                    <CardContent>{alerts.isLoading ? <ListSkeleton rows={2} /> : <BudgetAlerts alerts={alerts.data?.alerts ?? []} />}</CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Budget editor</CardTitle>
                    <CardDescription>
                        {isAdmin ? 'Project values win over global ones. An empty field or 0 removes that limit at this scope.' : 'Only administrators can change budgets.'}
                        {view ? ` Effective monthly limit comes from ${view.sources.monthlyUsd}; this scope spent ${formatUsd(view.spentUsd, currency)}.` : ''}
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    <form
                        className="grid gap-4 md:grid-cols-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            save.mutate();
                        }}
                    >
                        <SelectField label="Scope" value={scope} options={scopeOptions} onChange={(value) => setScope(String(value || 'global'))} disabled={!isAdmin} />
                        <SelectField label="At 100%" value={draft.action} options={ACTIONS} onChange={(value) => setDraft((current) => ({ ...current, action: (value || 'notify') as BudgetAction }))} disabled={!isAdmin} />
                        <TextField label="Monthly hard limit" type="number" min={0} step="1" inputMode="decimal" value={draft.monthlyUsd} onChange={(value) => setDraft((current) => ({ ...current, monthlyUsd: value }))} disabled={!isAdmin} placeholder="0 = no limit" />
                        <TextField label="Monthly soft limit" type="number" min={0} step="1" inputMode="decimal" value={draft.softUsd} onChange={(value) => setDraft((current) => ({ ...current, softUsd: value }))} disabled={!isAdmin} placeholder="0 = only the 50/80/100% alerts" />
                        <TextField label="Default limit per job" type="number" min={0} step="1" inputMode="decimal" value={draft.perJobUsd} onChange={(value) => setDraft((current) => ({ ...current, perJobUsd: value }))} disabled={!isAdmin} placeholder="0 = no default" />
                        <Field label="Model limits" hint="One per line: model=usd. provider/model, prefix* and * work." className="md:col-span-2" htmlFor="budget-model-limits">
                            <textarea
                                id="budget-model-limits"
                                className="min-h-24 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-sm"
                                value={draft.modelLimits}
                                onChange={(event) => setDraft((current) => ({ ...current, modelLimits: event.target.value }))}
                                disabled={!isAdmin}
                                placeholder={'claude-opus-4=200\nclaude-sonnet-*=80'}
                            />
                        </Field>
                        <div className="flex flex-wrap gap-2 md:col-span-2">
                            <LoadingButton type="submit" loading={save.isPending} disabled={!isAdmin}>Save budget</LoadingButton>
                            <Button type="button" variant="outline" disabled={!isAdmin || reset.isPending} onClick={() => reset.mutate()}>
                                <Trash2Icon className="size-4" aria-hidden="true" /> Remove overrides
                            </Button>
                        </div>
                    </form>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                            <CardTitle className="text-base">Allocation</CardTitle>
                            <CardDescription>Project, harness and model for this period, with the project's monthly budget state.</CardDescription>
                        </div>
                        <div className="flex items-center gap-2">
                            <SelectField small value={period} options={PERIODS.map((entry) => ({ value: entry.value, label: entry.label }))} onChange={(value) => setPeriod((value || 'month') as typeof period)} />
                            <AllocationExport rows={allocation.data?.rows ?? []} currency={allocation.data?.currency ?? currency} />
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="grid gap-3">
                    {allocation.isLoading ? <ListSkeleton rows={4} /> : <AllocationTable rows={allocation.data?.rows ?? []} currency={allocation.data?.currency ?? currency} />}
                    {allocation.data?.rows.length ? (
                        <p className="text-xs text-muted-foreground">
                            {allocation.data.totals.jobs} jobs · {formatUsd(allocation.data.totals.costUsd, allocation.data.currency)} known · {allocation.data.totals.unpricedJobs} unpriced job{allocation.data.totals.unpricedJobs === 1 ? '' : 's'}.
                        </p>
                    ) : null}
                    {allocation.isError ? <p className="text-sm text-destructive">Could not load the allocation report.</p> : null}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Harness and model projection</CardTitle>
                    <CardDescription>Current month, projected from the days elapsed.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2">
                    {month?.byHarness.length ? (
                        month.byHarness.map((entry) => (
                            <div key={entry.harness} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
                                <span className="font-medium">{entry.harness}</span>
                                <span className="tabular-nums text-muted-foreground">
                                    {formatUsd(entry.costUsd, currency)} now · {formatUsd(entry.projectedUsd, currency)} projected · {entry.jobs} jobs
                                </span>
                            </div>
                        ))
                    ) : (
                        <p className="text-sm text-muted-foreground">Nothing recorded this month. Jobs that never report tokens do not appear.</p>
                    )}
                    {month?.byModel.length ? (
                        <div className="mt-2 overflow-x-auto border-t pt-2">
                            <table className="w-full min-w-[34rem] text-sm">
                                <thead>
                                    <tr className="text-xs uppercase tracking-wide text-muted-foreground">
                                        <th scope="col" className="py-1 pr-3 text-left font-medium">Model</th>
                                        <th scope="col" className="py-1 pr-3 text-right font-medium">Spent</th>
                                        <th scope="col" className="py-1 pr-3 text-right font-medium">Projected</th>
                                        <th scope="col" className="py-1 text-right font-medium">Jobs</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {month.byModel.map((entry) => (
                                        <tr key={`${entry.provider}\u0000${entry.model}`} className="border-b last:border-0">
                                            <th scope="row" className="max-w-60 truncate py-1 pr-3 text-left font-normal" title={`${entry.provider}/${entry.model}`}>
                                                {entry.provider ? `${entry.provider}/` : ''}{entry.model || 'unknown'}
                                                {entry.priced ? '' : ' · no price'}
                                            </th>
                                            <td className="py-1 pr-3 text-right tabular-nums">{entry.priced ? formatUsd(entry.costUsd, currency) : '—'}</td>
                                            <td className="py-1 pr-3 text-right tabular-nums">{entry.priced ? formatUsd(entry.projectedUsd, currency) : '—'}</td>
                                            <td className="py-1 text-right tabular-nums">{entry.jobs}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : null}
                </CardContent>
            </Card>
        </div>
    );
}
