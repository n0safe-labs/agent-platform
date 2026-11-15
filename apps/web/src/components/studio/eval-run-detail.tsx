import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2Icon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { ListSkeleton, Notice, StatusBadge, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { runOutcome, valueText, type EvalRun, type RegressionReport } from './eval-runs';

const percent = (value: number | null | undefined): string => (typeof value === 'number' ? `${Math.round(value * 100)}%` : '—');

const STATUS_TONE: Record<string, 'ok' | 'err' | 'warn' | 'info' | 'plain'> = {
    regressed: 'err',
    'still-failing': 'warn',
    fixed: 'ok',
    added: 'info',
    removed: 'plain',
    unchanged: 'plain',
};

export function RegressionView({ report }: { report: RegressionReport }) {
    return (
        <div className="grid gap-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={report.regressed ? 'err' : 'ok'}>{report.regressed ? 'Regressed' : 'No regression'}</StatusBadge>
                <span className="text-muted-foreground">
                    score {report.scoreDelta >= 0 ? '+' : ''}{Math.round(report.scoreDelta * 100)} pts · pass rate {report.passRateDelta >= 0 ? '+' : ''}{Math.round(report.passRateDelta * 100)} pts
                </span>
            </div>
            {report.reasons.length ? <p className="text-xs text-muted-foreground">Reasons: {report.reasons.join(', ')}</p> : null}
            {report.cases.length ? (
                <ul className="grid gap-1">
                    {report.cases.map((row) => (
                        <li key={row.caseId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2 py-1.5">
                            <span className="max-w-[30ch] truncate font-mono text-xs">{row.caseId}</span>
                            <span className="flex items-center gap-2 text-xs text-muted-foreground">
                                {percent(row.baselineScore)} → {percent(row.currentScore)}
                                <StatusBadge tone={STATUS_TONE[row.status] ?? 'plain'}>{row.status}</StatusBadge>
                            </span>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-muted-foreground">No per-case deltas.</p>
            )}
        </div>
    );
}

/** One recorded run: score, per-case checks, baseline regression and deletion. */
export function EvalRunDialog({ run, canWrite, onClose }: { run: EvalRun; canWrite: boolean; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [confirming, setConfirming] = useState(false);
    const detail = useQuery({ ...orpc.evals.getRun.queryOptions({ input: { scope: run.scope, key: run.key } }), retry: false });
    const compare = useQuery({ ...orpc.evals.compare.queryOptions({ input: { scope: run.scope, runKey: run.key } }), retry: false });
    const remove = useMutation(
        orpc.evals.removeRun.mutationOptions({
            onSuccess: async () => {
                await invalidateRouters(queryClient, 'evals');
                toast.success('Eval run deleted');
                onClose();
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const full = (detail.data?.run as unknown as EvalRun | undefined) ?? run;
    const summary = full.summary;
    const outcome = runOutcome(full);
    const recorded = full.regression ?? null;
    const report = (compare.data?.report as unknown as RegressionReport | undefined) ?? recorded;

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="flex flex-wrap items-center gap-2 break-all">
                        {full.suiteKey}{full.caseKey ? ` / ${full.caseKey}` : ''}
                        <StatusBadge tone={outcome === 'pass' ? 'ok' : outcome === 'fail' ? 'err' : 'plain'}>{outcome === 'unscored' ? 'unscored' : outcome}</StatusBadge>
                    </DialogTitle>
                    <DialogDescription>
                        Run <span className="font-mono text-xs">{full.key}</span> · {full.scope}
                        {full.updatedAt ? ` · ${relativeTime(full.updatedAt)}` : ''}
                        {full.harness ? ` · ${full.harness}` : ''}
                        {full.model ? ` · ${full.model}` : ''}
                        {full.variant ? ` · variant ${full.variant}` : ''}
                    </DialogDescription>
                </DialogHeader>

                {detail.isLoading ? <ListSkeleton rows={2} /> : detail.isError ? (
                    <Notice tone="err" title="Could not load the run">{detail.error.message}</Notice>
                ) : (
                    <div className="grid gap-4">
                        <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                            <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Score</p><p className="text-lg font-semibold tabular-nums">{percent(summary?.score)}</p></div>
                            <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Passed</p><p className="text-lg font-semibold tabular-nums text-success">{summary?.passed ?? '—'}</p></div>
                            <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Failed</p><p className="text-lg font-semibold tabular-nums text-destructive">{summary?.failed ?? '—'}</p></div>
                            <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Cases</p><p className="text-lg font-semibold tabular-nums">{summary?.total ?? '—'}</p></div>
                        </div>
                        {full.jobId ? <p className="text-xs text-muted-foreground">Job <span className="font-mono">{full.jobId}</span></p> : null}

                        <section className="grid gap-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Case results</h3>
                            {summary?.cases.length ? summary.cases.map((result) => (
                                <div key={result.caseId} className="grid gap-2 rounded-md border p-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="max-w-[32ch] truncate font-mono text-xs">{result.caseId}</span>
                                        <span className="flex items-center gap-2">
                                            {result.missing ? <StatusBadge tone="warn">missing output</StatusBadge> : null}
                                            <StatusBadge tone={result.passed ? 'ok' : 'err'}>{percent(result.score)} · {result.passed ? 'pass' : 'fail'}</StatusBadge>
                                        </span>
                                    </div>
                                    {result.checks.length ? (
                                        <ul className="grid gap-1.5">
                                            {result.checks.map((check) => (
                                                <li key={check.index} className="grid gap-0.5">
                                                    <div className="flex items-center gap-2 text-xs">
                                                        <StatusBadge tone={check.passed ? 'ok' : 'err'}>{check.passed ? 'pass' : 'fail'}</StatusBadge>
                                                        <span className="font-mono">{check.type}{check.weight === 1 ? '' : ` ×${check.weight}`}</span>
                                                    </div>
                                                    <p className="break-words font-mono text-[11px] text-muted-foreground">
                                                        actual {valueText(check.actual)} · expected {valueText(check.expected)}
                                                    </p>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : <p className="text-xs text-muted-foreground">No checks were run for this case.</p>}
                                </div>
                            )) : <p className="text-sm text-muted-foreground">The run recorded no case results.</p>}
                        </section>

                        <section className="grid gap-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Baseline regression</h3>
                            {compare.isLoading && !recorded ? <ListSkeleton rows={2} /> : report ? <RegressionView report={report} /> : (
                                <Notice tone="info" title="No baseline to compare against">
                                    {compare.isError ? compare.error.message : 'This run was recorded without a baseline.'}
                                </Notice>
                            )}
                        </section>

                        {confirming ? (
                            <Notice tone="warn" title={`Delete run ${full.key}?`}>
                                The stored run, its scores and its regression report are removed. Recording it again is not possible.
                            </Notice>
                        ) : null}
                    </div>
                )}

                <DialogFooter>
                    {confirming ? (
                        <>
                            <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
                            <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate({ scope: full.scope, key: full.key })}><Trash2Icon /> Delete run</Button>
                        </>
                    ) : (
                        <>
                            <Button variant="ghost" onClick={onClose}>Close</Button>
                            {canWrite ? <Button variant="outline" className="text-destructive" onClick={() => setConfirming(true)}><Trash2Icon /> Delete</Button> : null}
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
