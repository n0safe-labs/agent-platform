import { useMemo, useState } from 'react';
import { MinusIcon, PlusIcon } from 'lucide-react';
import { minimapMarkers, type MinimapKind } from '@/lib/job-cockpit';
import { bucketCountFor, densityBuckets, densityScale, jumpIndexForBucket, MINIMAP_ZOOMS, type MinimapZoom } from '@/lib/job-minimap';
import { itemDomId } from '@/lib/job-view';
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
 * A thin map of the transcript beside it: event density per slice, one dot per failure, phase change, question or card,
 * and zoom buttons that change how finely the session is sliced. Hidden below `lg`; the transcript toolbar carries the
 * same jumps there.
 */
export function TranscriptMinimap({ items, controller }: { items: readonly TranscriptItem[]; controller: TranscriptController }) {
    const [zoom, setZoom] = useState<MinimapZoom>(1);
    const markers = useMemo(() => minimapMarkers(items), [items]);
    const buckets = useMemo(() => densityBuckets(items, bucketCountFor(zoom)), [items, zoom]);
    const scale = useMemo(() => densityScale(buckets), [buckets]);
    if (!items.length) return null;

    const jumpToBucket = (index: number) => {
        const at = jumpIndexForBucket(buckets, index);
        const item = at === null ? null : items[at];
        if (item) controller.jumpTo(itemDomId(item));
    };

    return (
        <div className="absolute top-14 right-2 bottom-3 z-10 hidden w-6 flex-col items-center gap-1 lg:flex" aria-label="Transcript map">
            <div className="flex w-full flex-col items-center gap-0.5" role="group" aria-label="Timeline zoom">
                <button type="button" className="grid size-4 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40" aria-label="Zoom the timeline in" disabled={zoom === MINIMAP_ZOOMS.at(-1)} onClick={() => setZoom(MINIMAP_ZOOMS[Math.min(MINIMAP_ZOOMS.length - 1, MINIMAP_ZOOMS.indexOf(zoom) + 1)]!)}>
                    <PlusIcon className="size-3" />
                </button>
                <span className="text-[9px] tabular-nums text-muted-foreground" aria-live="polite">{zoom}×</span>
                <button type="button" className="grid size-4 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40" aria-label="Zoom the timeline out" disabled={zoom === MINIMAP_ZOOMS[0]} onClick={() => setZoom(MINIMAP_ZOOMS[Math.max(0, MINIMAP_ZOOMS.indexOf(zoom) - 1)]!)}>
                    <MinusIcon className="size-3" />
                </button>
            </div>
            <nav aria-label={`Transcript map: ${markers.length} marked place${markers.length === 1 ? '' : 's'}`} className="relative min-h-0 w-full flex-1">
                <div className="absolute inset-y-0 left-0 flex w-1.5 flex-col gap-px" aria-hidden="true">
                    {buckets.map((bucket) => (
                        <button
                            key={bucket.index}
                            type="button"
                            tabIndex={-1}
                            aria-label={`${bucket.count} event${bucket.count === 1 ? '' : 's'}${bucket.errors ? `, ${bucket.errors} error${bucket.errors === 1 ? '' : 's'}` : ''}`}
                            title={`${bucket.count} event${bucket.count === 1 ? '' : 's'}${bucket.errors ? ` · ${bucket.errors} error${bucket.errors === 1 ? '' : 's'}` : ''}`}
                            className={cn('min-h-px w-full rounded-[1px] outline-none', bucket.errors ? 'bg-destructive' : 'bg-foreground/25 hover:bg-foreground/60')}
                            style={{ opacity: bucket.errors ? Math.max(0.45, bucket.count / scale) : Math.max(0.15, bucket.count / scale) }}
                            onClick={() => jumpToBucket(bucket.index)}
                        />
                    ))}
                </div>
                <span className="absolute inset-y-0 left-[3px] w-px -translate-x-1/2 bg-border" aria-hidden="true" />
                {markers.map((marker) => (
                    <button
                        key={marker.id}
                        type="button"
                        title={marker.label}
                        aria-label={marker.label}
                        className="group absolute left-[3px] flex size-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        style={{ top: `${marker.position * 100}%` }}
                        onClick={() => controller.jumpTo(marker.domId)}
                    >
                        <span className={cn('size-1.5 rounded-full transition-transform group-hover:scale-150 group-focus-visible:scale-150 motion-reduce:transition-none', COLOR[marker.kind])} />
                    </button>
                ))}
            </nav>
        </div>
    );
}
