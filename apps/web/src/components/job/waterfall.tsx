import { useMemo } from 'react';
import { GanttChartIcon } from 'lucide-react';
import { DataSourceBadge } from '@/components/app/data-source';
import { EmptyState } from '@/components/app/kit';
import type { TranscriptController } from '@/components/session/transcript-controller';
import { duration } from '@/lib/format';
import { buildWaterfall, type CockpitTone } from '@/lib/job-cockpit';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

const TONE: Record<CockpitTone, string> = {
    ok: 'bg-success',
    err: 'bg-destructive',
    warn: 'bg-warning',
    info: 'bg-info',
    plain: 'bg-muted-foreground',
};

/** The session as a horizontal timeline: model turns, tool calls, the waits between turns and phase markers. */
export function WaterfallPanel({ session, live, now, controller }: { session: Pick<Session, 'turns' | 'items'>; live: boolean; now: number; controller: TranscriptController }) {
    const model = useMemo(() => buildWaterfall(session, { live, now }), [session, live, now]);
    if (!model) {
        return <EmptyState icon={<GanttChartIcon />} title="Nothing to map yet">Turns, tool calls and phase changes appear here as the agent works.</EmptyState>;
    }
    const toolCount = model.rows.filter((row) => row.kind === 'tool').reduce((sum, row) => sum + row.spans.length, 0);
    return (
        <section className="grid min-w-0 gap-2" aria-label="Session timeline">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Timeline</h3>
                <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    {duration(model.total)} · {session.turns.length} turn{session.turns.length === 1 ? '' : 's'} · {toolCount} tool call{toolCount === 1 ? '' : 's'}
                    <DataSourceBadge source="measured" detail="Built from the recorded turn and tool spans." />
                </p>
            </div>
            <div className="grid gap-1">
                {model.rows.map((row) => (
                    <div key={row.id} className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
                        <span className="truncate text-[10px] font-medium uppercase tracking-wide text-muted-foreground" title={row.label || undefined}>{row.label}</span>
                        <div className="relative h-4 overflow-hidden rounded-sm bg-muted/50">
                            {row.spans.map((span) => {
                                const left = ((span.start - model.start) / model.total) * 100;
                                const rawWidth = ((span.end - span.start) / model.total) * 100;
                                const instant = span.end <= span.start;
                                const className = cn(
                                    'absolute top-1/2 -translate-y-1/2',
                                    instant ? 'h-3 w-0.5 rounded-full' : 'h-2.5 min-w-0.5 rounded-[2px]',
                                    TONE[span.tone],
                                    span.domId && 'cursor-pointer hover:ring-2 hover:ring-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                );
                                const style = instant ? { left: `${left}%` } : { left: `${left}%`, width: `${Math.max(0.6, rawWidth)}%` };
                                if (!span.domId) {
                                    return <span key={span.id} className={className} style={style} title={span.detail} aria-hidden="true" />;
                                }
                                return (
                                    <button
                                        key={span.id}
                                        type="button"
                                        className={className}
                                        style={style}
                                        title={`${span.label} · ${span.detail}`}
                                        aria-label={`${span.label}: ${span.detail}. Show in the session`}
                                        onClick={() => controller.jumpTo(span.domId!)}
                                    />
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
            <p className="text-[11px] text-muted-foreground">Hover a bar for what happened; select one to jump to it in the session.</p>
        </section>
    );
}
