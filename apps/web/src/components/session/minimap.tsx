import { useMemo } from 'react';
import { minimapMarkers, type MinimapKind } from '@/lib/job-cockpit';
import type { TranscriptItem } from '@/lib/session';
import { cn } from '@/lib/utils';
import type { TranscriptController } from './transcript-controller';

const COLOR: Record<MinimapKind, string> = {
    error: 'bg-destructive',
    phase: 'bg-info',
    question: 'bg-warning',
    artifact: 'bg-success',
};

/**
 * A thin map of the transcript beside it: one dot per failure, phase change, question or card. Hidden below `lg`
 * (the transcript toolbar's error button and the rail carry the same jumps there).
 */
export function TranscriptMinimap({ items, controller }: { items: readonly TranscriptItem[]; controller: TranscriptController }) {
    const markers = useMemo(() => minimapMarkers(items), [items]);
    if (!markers.length) return null;
    return (
        <nav aria-label={`Transcript map: ${markers.length} marked place${markers.length === 1 ? '' : 's'}`} className="absolute bottom-3 right-3 top-14 z-10 hidden w-3 lg:flex">
            <div className="relative h-full w-full">
                <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border" aria-hidden="true" />
                {markers.map((marker) => (
                    <button
                        key={marker.id}
                        type="button"
                        title={marker.label}
                        aria-label={marker.label}
                        className="group absolute left-1/2 flex size-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        style={{ top: `${marker.position * 100}%` }}
                        onClick={() => controller.jumpTo(marker.domId)}
                    >
                        <span className={cn('size-1.5 rounded-full transition-transform group-hover:scale-150 group-focus-visible:scale-150 motion-reduce:transition-none', COLOR[marker.kind])} />
                    </button>
                ))}
            </div>
        </nav>
    );
}
