/** Tiny in-memory sliding-window limiter (single controller instance). */
export class RateLimiter {
    private readonly hits = new Map<string, number[]>();

    constructor(
        private readonly max: number,
        private readonly windowMs: number,
        private readonly now: () => number = Date.now,
    ) {}

    /** Records an attempt; returns false when the key is over its budget. */
    attempt(key: string): boolean {
        const cutoff = this.now() - this.windowMs;
        const recent = (this.hits.get(key) ?? []).filter((time) => time > cutoff);
        if (recent.length >= this.max) {
            this.hits.set(key, recent);
            return false;
        }
        recent.push(this.now());
        this.hits.set(key, recent);
        if (this.hits.size > 1000) this.prune(cutoff); // public endpoints key by client IP: keep the map bounded
        return true;
    }

    private prune(cutoff: number): void {
        for (const [key, times] of this.hits) if (times.every((time) => time <= cutoff)) this.hits.delete(key);
    }

    reset(key: string): void {
        this.hits.delete(key);
    }
}
