import { useMemo } from 'react';
import { ListTreeIcon } from 'lucide-react';
import { EmptyState } from '@/components/app/kit';
import { RelTime } from '@/components/session/rel-time';
import type { TranscriptController } from '@/components/session/transcript-controller';
import { transcriptCheckpoints, type CockpitTone } from '@/lib/job-cockpit';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

const TONE: Record<CockpitTone, string> = {
    ok: 'bg-success',
    err: 'bg-destructive',
    warn: 'bg-warning',
    info: 'bg-info',
    plain: 'bg-muted-foreground/60',
};

/** The steps worth jumping between: each turn, tool call, phase change, question and card. */
export function CheckpointPanel({ session, controller }: { session: Pick<Session, 'items' | 'turns'>; controller: TranscriptController }) {
    const checkpoints = useMemo(() => transcriptCheckpoints(session), [session]);
    if (!checkpoints.length) {
        return <EmptyState icon={<ListTreeIcon />} title="No steps yet">The agent's turns, calls and phase changes become a scrubber here.</EmptyState>;
    }
    return (
        <section className="grid gap-2" aria-label="Session steps">
            <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Steps</h3>
                <span className="text-[11px] tabular-nums text-muted-foreground">{checkpoints.length}</span>
            </div>
            <ol className="grid gap-0.5">
                {checkpoints.map((checkpoint) => (
                    <li key={checkpoint.id}>
                        <button
                            type="button"
                            className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => controller.jumpTo(checkpoint.domId)}
                            aria-label={`Jump to ${checkpoint.label}`}
                        >
                            <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', TONE[checkpoint.tone])} aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium">{checkpoint.label}</span>
                                {checkpoint.detail ? <span className="block truncate text-xs text-muted-foreground">{checkpoint.detail}</span> : null}
                            </span>
                            <RelTime iso={checkpoint.at} className="shrink-0 text-[10px] text-muted-foreground" />
                        </button>
                    </li>
                ))}
            </ol>
        </section>
    );
}
