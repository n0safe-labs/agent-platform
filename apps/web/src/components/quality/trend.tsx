import { useMemo } from 'react';
import { ActivityIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, StatusBadge } from '@/components/app/kit';
import { evalTrends, type SuiteTrend } from '@/components/quality/trend-data';
import { relativeTime } from '@/lib/format';
import type { TestRun } from '@/lib/quality';
import { cn } from '@/lib/utils';

const percent = (value: number | null): string => (value === null ? '—' : `${Math.round(value * 100)}%`);
const barTone = (status: SuiteTrend['points'][number]['status']): string =>
    status === 'fail' ? 'bg-destructive/70' : status === 'pass' ? 'bg-success/70' : 'bg-muted';
const markerTone = (status: SuiteTrend['points'][number]['status']): string =>
    status === 'fail' ? 'bg-destructive' : status === 'pass' ? 'bg-success' : 'bg-muted-foreground/40';

function SuiteTrendCard({ trend }: { trend: SuiteTrend }) {
    const passes = trend.points.filter((point) => point.status === 'pass').length;
    const fails = trend.points.filter((point) => point.status === 'fail').length;
    const latest = trend.latest;
    return (
        <Card>
            <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                        <CardTitle className="truncate font-mono text-sm" title={trend.suite}>{trend.suite}</CardTitle>
                        <CardDescription>{trend.points.length} run{trend.points.length === 1 ? '' : 's'} · last {relativeTime(trend.lastAt)}</CardDescription>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={latest === null ? 'plain' : latest >= 1 ? 'ok' : latest >= 0.8 ? 'warn' : 'err'}>{percent(latest)}</StatusBadge>
                        {trend.delta === null ? null : (
                            <span className={cn('text-xs tabular-nums', trend.delta >= 0 ? 'text-success' : 'text-destructive')}>
                                {trend.delta >= 0 ? '+' : ''}{Math.round(trend.delta * 100)} pp
                            </span>
                        )}
                    </div>
                </div>
            </CardHeader>
            <CardContent>
                <figure className="grid gap-2">
                    <div
                        className="flex h-24 items-end gap-1"
                        role="img"
                        aria-label={`${trend.suite}: ${trend.points.length} runs, latest pass share ${percent(latest)}; ${passes} run${passes === 1 ? '' : 's'} fully passed and ${fails} had failures.`}
                    >
                        {trend.points.map((point) => (
                            <div
                                key={point.id}
                                className={cn('min-w-0 flex-1 rounded-t', barTone(point.status))}
                                style={{ height: point.score === null ? '6%' : `${Math.max(6, point.score * 100)}%` }}
                                title={`${relativeTime(point.at)} · ${percent(point.score)} · ${point.passed} passed / ${point.failed} failed`}
                            />
                        ))}
                    </div>
                    <div className="flex gap-1" aria-hidden="true">
                        {trend.points.map((point) => (
                            <span key={point.id} className={cn('h-1.5 min-w-0 flex-1 rounded-full', markerTone(point.status))} />
                        ))}
                    </div>
                    <figcaption className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>Bar: pass share of counted tests in one run, oldest to newest.</span>
                        <span className="flex items-center gap-1"><span className="size-1.5 rounded-full bg-success" aria-hidden="true" /> all passed</span>
                        <span className="flex items-center gap-1"><span className="size-1.5 rounded-full bg-destructive" aria-hidden="true" /> failures</span>
                        <span className="flex items-center gap-1"><span className="size-1.5 rounded-full bg-muted-foreground/40" aria-hidden="true" /> no counts</span>
                    </figcaption>
                    <details className="text-xs text-muted-foreground">
                        <summary className="cursor-pointer select-none">Run values ({trend.points.length})</summary>
                        <div className="mt-2 overflow-x-auto">
                            <table className="w-full min-w-64 text-left">
                                <caption className="sr-only">Runs of {trend.suite}, oldest first</caption>
                                <thead>
                                    <tr className="text-muted-foreground">
                                        <th scope="col" className="py-1 pr-3 font-medium">When</th>
                                        <th scope="col" className="py-1 pr-3 text-right font-medium">Passed</th>
                                        <th scope="col" className="py-1 pr-3 text-right font-medium">Failed</th>
                                        <th scope="col" className="py-1 text-right font-medium">Score</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {trend.points.map((point) => (
                                        <tr key={point.id}>
                                            <td className="py-0.5 pr-3" title={point.at}>{relativeTime(point.at)}</td>
                                            <td className="py-0.5 pr-3 text-right tabular-nums">{point.passed}</td>
                                            <td className={cn('py-0.5 pr-3 text-right tabular-nums', point.failed > 0 && 'text-destructive')}>{point.failed}</td>
                                            <td className="py-0.5 text-right tabular-nums">{percent(point.score)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </details>
                </figure>
            </CardContent>
        </Card>
    );
}

/** A small score trend per suite over the runs of the selected job, with no chart library and no new endpoint. */
export function ScoreTrend({ runs }: { runs: ReadonlyArray<TestRun> }) {
    const suites = useMemo(() => evalTrends(runs), [runs]);
    if (!suites.length) {
        return (
            <EmptyState icon={<ActivityIcon />} title="No eval runs to trend">
                The selected job recorded no test command in its events. Choose a job that ran tests; the trend never leaves this browser.
            </EmptyState>
        );
    }
    return <div className="grid gap-3">{suites.map((trend) => <SuiteTrendCard key={trend.suite} trend={trend} />)}</div>;
}
