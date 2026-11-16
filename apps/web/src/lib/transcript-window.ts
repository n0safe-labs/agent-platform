/**
 * Windowing for the transcript: it renders only the rows around the viewport, with measured heights where the browser
 * already reported them and an estimate for the rest. Pure, so the arithmetic is tested without a DOM.
 */

/** What a row costs before it has been measured. Long messages and diffs grow after the first paint. */
export const ROW_ESTIMATE = 92;

export type HeightLookup = { get(key: string): number | undefined };

/** Offsets of every row, plus the total height of the list. Missing heights fall back to the estimate. */
export function stackRows(keys: readonly string[], heights: HeightLookup | Readonly<Record<string, number>>, estimate = ROW_ESTIMATE): { offsets: number[]; sizes: number[]; total: number } {
    const offsets: number[] = [];
    const sizes: number[] = [];
    let at = 0;
    for (const key of keys) {
        const lookup = heights as unknown as { get?: (key: string) => number | undefined; [key: string]: number | ((key: string) => number | undefined) | undefined };
        const measured = typeof lookup.get === 'function' ? lookup.get(key) : (lookup[key] as number | undefined);
        const size = measured && measured > 0 ? measured : estimate;
        offsets.push(at);
        sizes.push(size);
        at += size;
    }
    return { offsets, sizes, total: at };
}

/**
 * The rows to render for a viewport: the first row whose bottom crosses the top edge, through the last row whose top is
 * above the bottom edge, with `overscan` rows on each side. Empty lists render nothing.
 */
export function windowFor(offsets: readonly number[], sizes: readonly number[], total: number, scrollTop: number, viewportHeight: number, overscan = 4): { start: number; end: number } {
    if (!offsets.length) return { start: 0, end: 0 };
    const top = Math.max(0, scrollTop);
    const bottom = top + Math.max(0, viewportHeight);
    let first = offsets.length - 1;
    for (let index = 0; index < offsets.length; index += 1) {
        if (offsets[index]! + sizes[index]! > top) {
            first = index;
            break;
        }
    }
    let last = first;
    for (let index = first; index < offsets.length; index += 1) {
        if (offsets[index]! >= bottom) break;
        last = index;
    }
    return { start: Math.max(0, first - overscan), end: Math.min(offsets.length, last + 1 + overscan) };
}

/** The row index to scroll to so `index` sits `pad` pixels below the top edge. */
export const scrollToRow = (offsets: readonly number[], index: number, pad = 8): number => (index >= 0 && index < offsets.length ? Math.max(0, offsets[index]! - pad) : 0);

/** A turn a person can jump to: its first transcript item (or call) and the window it covers. */
export type TurnAnchor = { id: string; label: string; at: string; endAt: string | null; index: number };

const TURN_LABEL = (index: number) => `Turn ${index + 1}`;

export function turnAnchors(turns: ReadonlyArray<{ id: string; startedAt: string; endedAt?: string }>): TurnAnchor[] {
    return turns.map((turn, index) => ({ id: turn.id, label: TURN_LABEL(index), at: turn.startedAt, endAt: turn.endedAt ?? null, index }));
}

/** The turn that owns a timestamp: the last turn that started at or before it. Null before the first turn. */
export function turnAt(turns: ReadonlyArray<{ id: string; startedAt: string }>, at: string): string | null {
    const time = Date.parse(at);
    if (!Number.isFinite(time)) return null;
    let found: string | null = null;
    for (const turn of turns) {
        if (Date.parse(turn.startedAt) <= time) found = turn.id;
        else break;
    }
    return found;
}

/** The first row whose key belongs to a turn, for "jump to turn". */
export function firstRowOfTurn(keys: readonly string[], turnOf: ReadonlyMap<string, string>, turnId: string): number {
    for (let index = 0; index < keys.length; index += 1) if (turnOf.get(keys[index]!) === turnId) return index;
    return -1;
}
