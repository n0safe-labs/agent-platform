/** Conformance history for one harness: sparkline, run table and a regression badge. */
import { useState } from 'react';
import { LineChartIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Notice, StatusBadge } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { str } from '@/lib/studio';
import { harnessApi } from './harness-tools';

interface TrendPoint {
    at: string;
    documentVersion: number;
    score: number;
    total: number;
    passed: number;
    failed: number;
    regressions: number;
}

interface Trend {
    harnessKey: string;
    points: TrendPoint[];
    latest: TrendPoint | null;
    previous: TrendPoint | null;
    delta: number;
    regressed: boolean;
    runs: number;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

/** 260×64 polyline; one point per run, newest on the right. */
export function trendSparkline(points: readonly TrendPoint[], width = 260, height = 64): string {
    if (points.length === 0) return '';
    const x = (index: number) => (points.length === 1 ? width / 2 : (index / (points.length - 1)) * width);
    const y = (score: number) => height - (Math.min(100, Math.max(0, score)) / 100) * height;
    return points.map((point, index) => `${x(index).toFixed(1)},${y(point.score).toFixed(1)}`).join(' ');
}

export function HarnessConformanceTrendPanel({ scope, key }: { scope: string; key: string }) {
    const [trend, setTrend] = useState<Trend | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const report = await harnessApi.conformanceTrend({ scope, key });
            setTrend(report.trend as Trend);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const newestFirst = trend ? [...trend.points].reverse() : [];

    return (
        <section className="grid gap-2 rounded-md border p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium"><LineChartIcon className="size-4" /> Conformance trend</p>
            <p className="text-xs text-muted-foreground">Every stored conformance run, keyed by this harness and the version it exercised. A lower score or more regressions than the previous run is a regression.</p>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                <LineChartIcon /> {busy ? 'Reading runs…' : 'Show trend'}
            </Button>
            {error ? <Notice tone="err" title="Could not read the trend">{error}</Notice> : null}
            {trend ? (
                trend.runs === 0 ? (
                    <Notice tone="info" title="No runs yet">Run conformance above to start the history.</Notice>
                ) : (
                    <div className="grid gap-3 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">{trend.runs} run{trend.runs === 1 ? '' : 's'}</Badge>
                            <Badge variant="secondary">latest score {str(trend.latest?.score, '0')}</Badge>
                            <Badge variant="outline">v{str(trend.latest?.documentVersion, '?')}</Badge>
                            {trend.regressed ? <StatusBadge tone="err">regression</StatusBadge> : <StatusBadge tone="ok">no regression</StatusBadge>}
                            {trend.previous ? (
                                <span className={trend.delta < 0 ? 'text-destructive' : 'text-muted-foreground'}>
                                    {trend.delta > 0 ? '+' : ''}{trend.delta} vs previous run
                                </span>
                            ) : null}
                        </div>
                        <svg viewBox={`0 0 260 64`} className="h-16 w-full max-w-xs overflow-visible" role="img" aria-label="Conformance score history">
                            <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={trendSparkline(trend.points)} />
                            {trend.points.length === 1 && trend.latest ? (
                                <circle cx={130} cy={64 - (Math.min(100, Math.max(0, trend.latest.score)) / 100) * 64} r="3" fill="currentColor" />
                            ) : null}
                        </svg>
                        <div className="overflow-x-auto rounded-md border">
                            <table className="w-full text-left text-xs">
                                <thead className="bg-muted/50 text-muted-foreground">
                                    <tr>
                                        <th className="px-2 py-1.5 font-medium">When</th>
                                        <th className="px-2 py-1.5 font-medium">Version</th>
                                        <th className="px-2 py-1.5 font-medium">Score</th>
                                        <th className="px-2 py-1.5 font-medium">Passed</th>
                                        <th className="px-2 py-1.5 font-medium">Regressions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {newestFirst.map((point) => (
                                        <tr key={`${point.at}-${point.documentVersion}`} className="border-t">
                                            <td className="px-2 py-1.5">{relativeTime(point.at)}</td>
                                            <td className="px-2 py-1.5">v{point.documentVersion}</td>
                                            <td className="px-2 py-1.5">{point.score}</td>
                                            <td className="px-2 py-1.5">{point.passed}/{point.total}</td>
                                            <td className={point.regressions ? 'px-2 py-1.5 text-destructive' : 'px-2 py-1.5'}>{point.regressions}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )
            ) : null}
        </section>
    );
}
