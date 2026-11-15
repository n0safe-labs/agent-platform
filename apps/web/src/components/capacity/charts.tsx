import { formatUsd } from '@/lib/observability';
import type { QueuePoint } from '@/lib/capacity';

/** Daily spend bars with a table for exact values (the SVG alone is not enough for assistive tech). */
export function CostBars({ series, currency }: { series: ReadonlyArray<{ day: string; costUsd: number }>; currency: string }) {
    if (!series.length) return <p className="text-sm text-muted-foreground">No daily spend in this period.</p>;
    const max = Math.max(...series.map((point) => point.costUsd), 0.000001);
    const last = series[series.length - 1];
    return (
        <figure className="grid gap-2">
            <div className="flex h-28 items-end gap-1" role="img" aria-label={`Daily spend from ${series[0].day} to ${last.day}. Highest day ${formatUsd(max, currency)}, latest ${formatUsd(last.costUsd, currency)}.`}>
                {series.map((point) => (
                    <div
                        key={point.day}
                        className="min-w-0 flex-1 rounded-t bg-primary/70"
                        style={{ height: `${Math.max(2, (point.costUsd / max) * 100)}%` }}
                        title={`${point.day}: ${formatUsd(point.costUsd, currency)}`}
                    />
                ))}
            </div>
            <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                <span>{series[0].day}</span>
                <span>peak {formatUsd(max, currency)}</span>
                <span>{last.day}</span>
            </figcaption>
            <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">Daily values ({series.length})</summary>
                <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-64 text-left">
                        <caption className="sr-only">Daily spend in {currency}</caption>
                        <thead>
                            <tr><th scope="col" className="py-1 pr-3 font-medium">Day</th><th scope="col" className="py-1 text-right font-medium">Cost</th></tr>
                        </thead>
                        <tbody>
                            {series.map((point) => (
                                <tr key={point.day}><td className="py-0.5 pr-3">{point.day}</td><td className="py-0.5 text-right tabular-nums">{formatUsd(point.costUsd, currency)}</td></tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </figure>
    );
}

/** Projected backlog over the forecast horizon, with the configured concurrency as a dashed ceiling line. */
export function QueueChart({ series, concurrency }: { series: ReadonlyArray<QueuePoint>; concurrency: number }) {
    if (!series.length) return null;
    const width = 640;
    const height = 180;
    const pad = 12;
    const max = Math.max(concurrency, ...series.map((point) => point.backlog), 1);
    const x = (index: number) => pad + (series.length === 1 ? 0 : (index / (series.length - 1)) * (width - pad * 2));
    const y = (value: number) => height - pad - (value / max) * (height - pad * 2);
    const line = series.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point.backlog).toFixed(1)}`).join(' ');
    const peak = series.reduce((best, point) => (point.backlog > best.backlog ? point : best), series[0]);
    const hourly = series.filter((point) => point.minute % 60 === 0 || point === series[series.length - 1]);
    return (
        <figure className="grid gap-2">
            <svg viewBox={`0 0 ${width} ${height}`} className="h-44 w-full" role="img" aria-label={`Projected backlog over ${series[series.length - 1].minute} minutes: peak ${peak.backlog.toFixed(1)} jobs at minute ${peak.minute}, ending at ${series[series.length - 1].backlog.toFixed(1)}.`}>
                <title>Projected queue and running jobs</title>
                <line x1={pad} x2={width - pad} y1={y(concurrency)} y2={y(concurrency)} stroke="currentColor" strokeDasharray="4 4" className="text-warning/70" vectorEffect="non-scaling-stroke" />
                <path d={line} fill="none" stroke="currentColor" strokeWidth={2} className="text-primary" vectorEffect="non-scaling-stroke" />
                <circle cx={x(series.length - 1)} cy={y(series[series.length - 1].backlog)} r={3} className="fill-primary" />
            </svg>
            <figcaption className="text-xs text-muted-foreground">Solid: backlog (queued + running). Dashed: configured concurrency ({concurrency}). Planning model, not a live queue.</figcaption>
            <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">Hourly values</summary>
                <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-64 text-left">
                        <caption className="sr-only">Projected queue by hour</caption>
                        <thead>
                            <tr><th scope="col" className="py-1 pr-3 font-medium">Minute</th><th scope="col" className="py-1 pr-3 text-right font-medium">Queued</th><th scope="col" className="py-1 pr-3 text-right font-medium">Running</th><th scope="col" className="py-1 text-right font-medium">Backlog</th></tr>
                        </thead>
                        <tbody>
                            {hourly.map((point) => (
                                <tr key={point.minute}>
                                    <td className="py-0.5 pr-3 tabular-nums">{point.minute}</td>
                                    <td className="py-0.5 pr-3 text-right tabular-nums">{point.queue.toFixed(1)}</td>
                                    <td className="py-0.5 pr-3 text-right tabular-nums">{point.running.toFixed(1)}</td>
                                    <td className="py-0.5 text-right tabular-nums">{point.backlog.toFixed(1)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </figure>
    );
}
