import { describe, expect, it } from 'vitest';
import { isDue, type DueInput } from './schedule';

const NOW = Date.parse('2026-11-12T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000);
const source = (extra: Partial<DueInput> = {}): DueInput => ({ kind: 'web', enabled: true, live: false, status: 'idle', intervalHours: 24, lastSyncAt: hoursAgo(25), updatedAt: hoursAgo(25), ...extra });

describe('isDue', () => {
    it('is due once the interval has elapsed', () => {
        expect(isDue(source(), NOW)).toBe(true);
        expect(isDue(source({ lastSyncAt: hoursAgo(23) }), NOW)).toBe(false);
        expect(isDue(source({ lastSyncAt: hoursAgo(24) }), NOW)).toBe(true);
    });
    it('is due when never synced', () => {
        expect(isDue(source({ lastSyncAt: null }), NOW)).toBe(true);
    });
    it('skips hand-only, disabled, live, text and already-syncing sources', () => {
        expect(isDue(source({ intervalHours: 0 }), NOW)).toBe(false);
        expect(isDue(source({ enabled: false }), NOW)).toBe(false);
        expect(isDue(source({ live: true, kind: 'plugin' }), NOW)).toBe(false);
        expect(isDue(source({ kind: 'text' }), NOW)).toBe(false);
        expect(isDue(source({ status: 'syncing' }), NOW)).toBe(false);
    });
    it('waits a full interval after a failure', () => {
        expect(isDue(source({ status: 'error', updatedAt: hoursAgo(1) }), NOW)).toBe(false);
        expect(isDue(source({ status: 'error', lastSyncAt: null, updatedAt: hoursAgo(1) }), NOW)).toBe(false);
        expect(isDue(source({ status: 'error', updatedAt: hoursAgo(30) }), NOW)).toBe(true);
    });
});
