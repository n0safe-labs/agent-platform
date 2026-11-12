import { describe, expect, it } from 'vitest';
import { RateLimiter } from './rate-limiter';

describe('RateLimiter', () => {
    it('allows up to max attempts per window, per key, then recovers', () => {
        let now = 0;
        const limiter = new RateLimiter(2, 1000, () => now);
        expect(limiter.attempt('a')).toBe(true);
        expect(limiter.attempt('a')).toBe(true);
        expect(limiter.attempt('a')).toBe(false);
        expect(limiter.attempt('b')).toBe(true);
        now = 1001;
        expect(limiter.attempt('a')).toBe(true);
        limiter.reset('a');
        expect(limiter.attempt('a')).toBe(true);
    });

    it('drops expired keys so the map stays bounded', () => {
        let now = 0;
        const limiter = new RateLimiter(1, 1000, () => now);
        for (let i = 0; i < 1001; i++) limiter.attempt(`ip${i}`);
        now = 5000;
        limiter.attempt('fresh');
        expect((limiter as unknown as { hits: Map<string, number[]> }).hits.size).toBe(1);
    });
});
