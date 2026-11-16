/**
 * A turn budget with two limits: an inactivity timeout that every observed action resets, and a hard maximum.
 * A long run that keeps making progress is not killed by the same clock as a stuck one.
 */
export type ProgressTimeout =
    | { kind: 'idle'; idleMs: number; last: string }
    | { kind: 'max'; maxMs: number };

export class ProgressTimer {
    private idle: ReturnType<typeof setTimeout> | undefined;
    private max: ReturnType<typeof setTimeout> | undefined;
    private last = 'none';
    private done = false;

    constructor(
        private readonly idleMs: number,
        private readonly maxMs: number,
        private readonly onTimeout: (timeout: ProgressTimeout) => void,
    ) {}

    start(): void {
        this.max = setTimeout(() => this.fire({ kind: 'max', maxMs: this.maxMs }), this.maxMs);
        this.touch('turn started');
    }

    /** Resets the inactivity clock; ignored after the first timeout. */
    touch(activity = 'activity'): void {
        if (this.done) return;
        this.last = activity;
        clearTimeout(this.idle);
        this.idle = setTimeout(() => this.fire({ kind: 'idle', idleMs: this.idleMs, last: this.last }), this.idleMs);
    }

    stop(): void {
        this.done = true;
        clearTimeout(this.idle);
        clearTimeout(this.max);
    }

    private fire(timeout: ProgressTimeout): void {
        if (this.done) return;
        this.stop();
        this.onTimeout(timeout);
    }
}
