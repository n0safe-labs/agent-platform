import { useMemo } from 'react';
import { TimerIcon } from 'lucide-react';
import { EmptyState } from '@/components/app/kit';
import { duration } from '@/lib/format';
import type { JobEvent } from '@/lib/session';

export interface TelemetrySummary {
    modelCalls: number;
    p50Ms: number | null;
    p95Ms: number | null;
    toolCalls: number;
    slowestTool: { tool: string; durationMs: number } | null;
    retries: number;
    breakerOpens: number;
    budgetFlags: number;
}

const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function percentile(sorted: readonly number[], p: number): number | null {
    if (!sorted.length) return null;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? null;
}

/** Everything the panel shows, derived only from the job's recorded events. */
export function summarizeTelemetry(events: readonly JobEvent[]): TelemetrySummary {
    const model: number[] = [];
    let toolCalls = 0;
    let slowestTool: TelemetrySummary['slowestTool'] = null;
    let retries = 0;
    let breakerOpens = 0;
    let budgetFlags = 0;

    for (const event of events) {
        const payload = event.payload ?? {};
        if (event.type === 'agent.retry') retries += 1;
        if (event.type === 'agent.breaker' && payload.state === 'open') breakerOpens += 1;
        if (event.type === 'agent.budget') budgetFlags += 1;
        if (event.type !== 'agent.span') continue;

        const durationMs = asNumber(payload.durationMs);
        if (durationMs === null) continue;
        if (payload.kind === 'model') {
            model.push(durationMs);
        } else if (payload.kind === 'tool') {
            toolCalls += 1;
            const attributes = payload.attributes;
            const toolName =
                attributes && typeof attributes === 'object' && typeof (attributes as Record<string, unknown>).toolName === 'string'
                    ? ((attributes as Record<string, unknown>).toolName as string)
                    : 'tool';
            if (!slowestTool || durationMs > slowestTool.durationMs) slowestTool = { tool: toolName, durationMs };
        }
    }

    const sorted = [...model].sort((left, right) => left - right);
    return {
        modelCalls: model.length,
        p50Ms: percentile(sorted, 0.5),
        p95Ms: percentile(sorted, 0.95),
        toolCalls,
        slowestTool,
        retries,
        breakerOpens,
        budgetFlags,
    };
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
    return (
        <div className="rounded-md border px-2.5 py-1.5">
            <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
            <dd className="text-sm font-medium tabular-nums">{value}</dd>
            {hint ? <dd className="truncate text-[11px] text-muted-foreground" title={hint}>{hint}</dd> : null}
        </div>
    );
}

/** Compact run health: model latency percentiles, retry and breaker counts, and the slowest tool call. */
export function TelemetryPanel({ events }: { events: readonly JobEvent[] }) {
    const summary = useMemo(() => summarizeTelemetry(events), [events]);
    if (!summary.modelCalls && !summary.toolCalls && !summary.retries && !summary.breakerOpens) {
        return <EmptyState icon={<TimerIcon />} title="No telemetry yet">Model calls, tool calls, retries and budget overruns appear here as the agent works.</EmptyState>;
    }
    return (
        <section className="grid gap-2" aria-label="Run telemetry">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Telemetry</h3>
                <p className="text-[11px] text-muted-foreground">
                    {summary.modelCalls} model call{summary.modelCalls === 1 ? '' : 's'} · {summary.toolCalls} tool call{summary.toolCalls === 1 ? '' : 's'}
                </p>
            </div>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="Model p50" value={duration(summary.p50Ms)} />
                <Stat label="Model p95" value={duration(summary.p95Ms)} />
                <Stat label="Retries" value={String(summary.retries)} />
                <Stat label="Breaker opens" value={String(summary.breakerOpens)} />
            </dl>
            <p className="text-[11px] text-muted-foreground">
                {summary.slowestTool
                    ? `Slowest tool: ${summary.slowestTool.tool} · ${duration(summary.slowestTool.durationMs)}`
                    : 'No tool call recorded yet.'}
                {summary.budgetFlags ? ` · ${summary.budgetFlags} latency budget flag${summary.budgetFlags === 1 ? '' : 's'}` : ''}
            </p>
        </section>
    );
}
