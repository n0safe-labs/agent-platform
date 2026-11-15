import { describe, expect, it } from 'vitest';
import { SlidingWindowRateLimiter } from './rate-limiter';

function setup() {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter({ clock: () => now });
    return { limiter, advance: (ms: number) => (now += ms), at: () => now };
}

describe('SlidingWindowRateLimiter', () => {
    it('allows up to the limit then denies with retry-after', () => {
        const { limiter } = setup();
        expect(limiter.acquire('tool:a', 2, 10_000)).toMatchObject({ allowed: true, remaining: 1 });
        expect(limiter.acquire('tool:a', 2, 10_000)).toMatchObject({ allowed: true, remaining: 0 });
        const denied = limiter.acquire('tool:a', 2, 10_000);
        expect(denied).toEqual({ allowed: false, reason: 'rate-limit-exceeded', remaining: 0, retryAfterMs: 10_000 });
    });

    it('slides the window deterministically', () => {
        const { limiter, advance } = setup();
        expect(limiter.acquire('k', 1, 1_000).allowed).toBe(true);
        advance(999);
        expect(limiter.acquire('k', 1, 1_000)).toMatchObject({ allowed: false, retryAfterMs: 1 });
        advance(1);
        expect(limiter.acquire('k', 1, 1_000).allowed).toBe(true);
    });

    it('charges cost and reports the wait for enough slots', () => {
        const { limiter } = setup();
        expect(limiter.acquire('k', 5, 1_000, 3).allowed).toBe(true);
        expect(limiter.acquire('k', 5, 1_000, 3)).toMatchObject({ allowed: false, retryAfterMs: 1_000 });
        expect(limiter.acquire('k', 5, 1_000, 2).allowed).toBe(true);
        expect(limiter.acquire('k', 5, 1_000)).toMatchObject({ allowed: false, remaining: 0 });
    });

    it('isolates keys and exposes peek/reset', () => {
        const { limiter } = setup();
        limiter.acquire('tool:a', 1, 1_000);
        expect(limiter.acquire('tool:b', 1, 1_000).allowed).toBe(true);
        expect(limiter.peek('tool:a', 2, 1_000)).toEqual({ used: 1, remaining: 1 });
        limiter.reset('tool:a');
        expect(limiter.peek('tool:a', 2, 1_000)).toEqual({ used: 0, remaining: 2 });
        limiter.reset();
        expect(limiter.peek('tool:b', 2, 1_000)).toEqual({ used: 0, remaining: 2 });
    });

    it('rejects invalid arguments', () => {
        const { limiter } = setup();
        expect(() => limiter.acquire('', 1, 1_000)).toThrow(/key/);
        expect(() => limiter.acquire('k', 0, 1_000)).toThrow(/limit/);
        expect(() => limiter.acquire('k', 1, 0)).toThrow(/windowMs/);
        expect(() => limiter.acquire('k', 1, 1_000, -1)).toThrow(/cost/);
    });
});
