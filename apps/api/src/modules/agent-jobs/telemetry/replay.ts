/**
 * Trace replay: deterministic span ordering by start time (then span id), cursor stepping and bounded annotations.
 * Spans are never mutated.
 */

import type { Span } from './span';

export interface ReplayAnnotation {
    id: string;
    spanId: string;
    text: string;
    at: number;
    /** Position of the span in replay order. */
    index: number;
}

export interface TraceReplayOptions {
    now?: () => number;
    maxAnnotations?: number;
}

const compareText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const orderSpans = (left: Span, right: Span): number =>
    left.startTime - right.startTime || compareText(left.spanId, right.spanId);

export class TraceReplay {
    private readonly ordered: Span[];
    private readonly positions = new Map<string, number>();
    private readonly notes: ReplayAnnotation[] = [];
    private readonly nowFn: () => number;
    private readonly maxAnnotations: number;
    private cursor = 0;
    private noteSequence = 0;
    private dropped = 0;

    constructor(spans: readonly Span[], options: TraceReplayOptions = {}) {
        if (!Array.isArray(spans)) throw new TypeError('replay spans must be an array');
        this.ordered = [...spans].sort(orderSpans);
        this.ordered.forEach((span, index) => this.positions.set(span.spanId, index));
        this.nowFn = options.now ?? Date.now;
        this.maxAnnotations = options.maxAnnotations ?? 500;
        if (!Number.isInteger(this.maxAnnotations) || this.maxAnnotations <= 0) {
            throw new RangeError('maxAnnotations must be a positive integer');
        }
    }

    get length(): number {
        return this.ordered.length;
    }

    get index(): number {
        return this.length === 0 ? -1 : this.cursor;
    }

    get current(): Span | null {
        return this.length === 0 ? null : this.ordered[this.cursor];
    }

    get atStart(): boolean {
        return this.length === 0 || this.cursor === 0;
    }

    get atEnd(): boolean {
        return this.length === 0 || this.cursor === this.length - 1;
    }

    get spans(): readonly Span[] {
        return [...this.ordered];
    }

    get annotations(): ReplayAnnotation[] {
        return this.notes.map((note) => ({ ...note }));
    }

    get droppedAnnotations(): number {
        return this.dropped;
    }

    /** Advances one span when possible and returns the current span (null only for an empty trace). */
    next(): Span | null {
        if (this.length === 0) return null;
        if (this.cursor < this.length - 1) this.cursor += 1;
        return this.current;
    }

    /** Moves back one span when possible and returns the current span (null only for an empty trace). */
    prev(): Span | null {
        if (this.length === 0) return null;
        if (this.cursor > 0) this.cursor -= 1;
        return this.current;
    }

    seek(index: number): Span | null {
        if (this.length === 0) throw new RangeError('cannot seek an empty trace');
        if (!Number.isInteger(index) || index < 0 || index >= this.length) {
            throw new RangeError(`replay index must be an integer between 0 and ${this.length - 1}`);
        }
        this.cursor = index;
        return this.current;
    }

    reset(): void {
        this.cursor = 0;
    }

    annotate(text: string, options: { spanId?: string; at?: number } = {}): ReplayAnnotation {
        if (typeof text !== 'string' || text.trim() === '') throw new TypeError('annotation text must be a non-empty string');
        const spanId = options.spanId ?? this.current?.spanId;
        if (spanId === undefined) throw new RangeError('cannot annotate an empty trace');
        const index = this.positions.get(spanId);
        if (index === undefined) throw new RangeError(`unknown span "${spanId}" in replay`);
        const at = options.at === undefined ? this.nowFn() : options.at;
        if (typeof at !== 'number' || !Number.isFinite(at)) throw new TypeError('annotation time must be finite');
        if (this.notes.length >= this.maxAnnotations) {
            this.notes.shift();
            this.dropped += 1;
        }
        this.noteSequence += 1;
        const note: ReplayAnnotation = {
            id: `note-${this.noteSequence}`,
            spanId,
            text: text.trim(),
            at,
            index,
        };
        this.notes.push(note);
        return { ...note };
    }

    annotationsFor(spanId: string): ReplayAnnotation[] {
        return this.notes.filter((note) => note.spanId === spanId).map((note) => ({ ...note }));
    }

    clearAnnotations(): void {
        this.notes.length = 0;
    }
}
