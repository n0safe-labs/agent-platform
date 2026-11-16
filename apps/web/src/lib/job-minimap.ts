/**
 * The transcript minimap's density: how much happened where, how many failures, and which row a bucket jumps to.
 * Pure so the bucketing is tested without the DOM.
 */
import type { TranscriptItem } from './session';

export type MinimapBucket = {
    /** 0-based position in the transcript. */
    index: number;
    from: number;
    to: number;
    count: number;
    errors: number;
    tools: number;
    messages: number;
    markers: number;
};

export type MinimapZoom = 1 | 2 | 4 | 8;

export const MINIMAP_ZOOMS: readonly MinimapZoom[] = [1, 2, 4, 8];

/** More zoom means more bars, never fewer than one row. */
export const bucketCountFor = (zoom: MinimapZoom, base = 16): number => base * zoom;

const isError = (item: TranscriptItem): boolean => (item.kind === 'tool' && (item.tool.isError === true || item.tool.status === 'denied')) || (item.kind === 'notice' && item.tone === 'err');
const isTool = (item: TranscriptItem): boolean => item.kind === 'tool';
const isMessage = (item: TranscriptItem): boolean => item.kind === 'text' || item.kind === 'reasoning';

/** One bucket per slice of the transcript, in order. Every item lands in exactly one bucket. */
export function densityBuckets(items: readonly TranscriptItem[], count: number): MinimapBucket[] {
    const buckets: MinimapBucket[] = [];
    if (!items.length) return buckets;
    const bucketsWanted = Math.max(1, Math.trunc(count));
    for (let index = 0; index < bucketsWanted; index += 1) {
        const from = Math.floor((index * items.length) / bucketsWanted);
        const to = Math.max(from, Math.floor(((index + 1) * items.length) / bucketsWanted) - 1);
        let errors = 0;
        let tools = 0;
        let messages = 0;
        let markers = 0;
        for (let at = from; at <= to; at += 1) {
            const item = items[at]!;
            if (isError(item)) {
                errors += 1;
                markers += 1;
            }
            if (isTool(item)) tools += 1;
            if (isMessage(item)) messages += 1;
            if (item.kind === 'questions' || item.kind === 'present') markers += 1;
        }
        buckets.push({ index, from, to, count: to - from + 1, errors, tools, messages, markers });
    }
    return buckets;
}

/** The bucket a click lands in: clamped so a last bar at 99% still owns the end of the transcript. */
export const bucketAtRatio = (buckets: readonly MinimapBucket[], ratio: number): MinimapBucket | null => {
    if (!buckets.length) return null;
    const safe = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
    return buckets[Math.min(buckets.length - 1, Math.floor(safe * buckets.length))] ?? null;
};

/** The transcript row a bucket opens. Empty buckets fall forward to the next populated one. */
export const jumpIndexForBucket = (buckets: readonly MinimapBucket[], index: number): number | null => {
    for (let at = Math.max(0, Math.trunc(index)); at < buckets.length; at += 1) {
        const bucket = buckets[at]!;
        if (bucket.count > 0) return bucket.from;
    }
    for (let at = Math.min(buckets.length - 1, Math.trunc(index)); at >= 0; at -= 1) {
        const bucket = buckets[at]!;
        if (bucket.count > 0) return bucket.to;
    }
    return null;
};

/** The heaviest bucket, used for the bar height scale; 1 avoids dividing by zero. */
export const densityScale = (buckets: readonly MinimapBucket[]): number => Math.max(1, ...buckets.map((bucket) => bucket.count));
