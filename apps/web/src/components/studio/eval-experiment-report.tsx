import { useQuery } from '@tanstack/react-query';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { ListSkeleton, Notice, StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';

export interface VariantMetrics {
    variant: string;
    harness: string;
    model: string | null;
    runs: number;
    cases: number;
    passed: number;
    failed: number;
    passRate: number;
    score: number;
    avgCost: number;
    avgDurationMs: number;
    guardrails: { passed: boolean; violations: string[] };
}

export interface ExperimentReport {
    experimentKey: string;
    variants: VariantMetrics[];
    winner: string | null;
    reason: string;
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;
const money = (value: number): string => (value === 0 ? '—' : `$${value.toFixed(4)}`);
const millis = (value: number): string => (value === 0 ? '—' : `${Math.round(value).toLocaleString()} ms`);

/** Per-variant metrics, guardrail violations and the winner of one recorded experiment. */
export function ExperimentReportDialog({ scope, experimentKey, onClose }: { scope: string; experimentKey: string; onClose: () => void }) {
    const query = useQuery({ ...orpc.evals.experimentReport.queryOptions({ input: { scope: scope === 'global' ? undefined : scope, experimentKey } }), retry: false });
    const report = query.data?.report as unknown as ExperimentReport | undefined;

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>Experiment report · {experimentKey}</DialogTitle>
                    <DialogDescription>Aggregated from recorded runs. A variant needs runs and clean guardrails to win.</DialogDescription>
                </DialogHeader>
                {query.isLoading ? <ListSkeleton rows={3} /> : query.isError ? (
                    <Notice tone="err" title="Could not load the report">{query.error.message}</Notice>
                ) : report ? (
                    <div className="grid gap-4">
                        <Notice tone={report.winner ? 'ok' : 'warn'} title={report.winner ? `Winner: ${report.winner}` : 'No winner'}>{report.reason}</Notice>
                        {report.variants.length ? (
                            <div className="overflow-x-auto">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                                            <th className="py-2 pr-3 font-medium">Variant</th>
                                            <th className="py-2 pr-3 font-medium">Runs</th>
                                            <th className="py-2 pr-3 font-medium">Pass rate</th>
                                            <th className="py-2 pr-3 font-medium">Score</th>
                                            <th className="py-2 pr-3 font-medium">Avg cost</th>
                                            <th className="py-2 pr-3 font-medium">Avg duration</th>
                                            <th className="py-2 font-medium">Guardrails</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {report.variants.map((variant) => (
                                            <tr key={variant.variant} className="border-b align-top last:border-0">
                                                <td className="py-2 pr-3">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="font-medium">{variant.variant}</span>
                                                        {report.winner === variant.variant ? <Badge variant="success">winner</Badge> : null}
                                                    </div>
                                                    <p className="text-xs text-muted-foreground">{variant.harness}{variant.model ? ` · ${variant.model}` : ''}</p>
                                                </td>
                                                <td className="py-2 pr-3 tabular-nums">{variant.runs}<span className="text-muted-foreground"> / {variant.cases} cases</span></td>
                                                <td className="py-2 pr-3 tabular-nums">{percent(variant.passRate)}</td>
                                                <td className="py-2 pr-3 tabular-nums">{percent(variant.score)}</td>
                                                <td className="py-2 pr-3 tabular-nums">{money(variant.avgCost)}</td>
                                                <td className="py-2 pr-3 tabular-nums">{millis(variant.avgDurationMs)}</td>
                                                <td className="py-2">
                                                    <StatusBadge tone={variant.guardrails.passed ? 'ok' : 'err'}>{variant.guardrails.passed ? 'pass' : 'fail'}</StatusBadge>
                                                    {variant.guardrails.violations.length ? (
                                                        <ul className="mt-1 grid gap-0.5 text-xs text-destructive">
                                                            {variant.guardrails.violations.map((violation) => <li key={violation}>{violation}</li>)}
                                                        </ul>
                                                    ) : null}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : <p className="text-sm text-muted-foreground">This experiment declares no variants.</p>}
                    </div>
                ) : null}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Close</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
