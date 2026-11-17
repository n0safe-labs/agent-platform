import { describe, expect, it } from 'vitest';
import { countSource, lastEventAge, runsSource } from '@/components/app/data-source';

describe('data provenance', () => {
    it('never turns an unreported number into a measurement', () => {
        expect(countSource(null)).toBe('unreported');
        expect(countSource(undefined)).toBe('unreported');
        expect(countSource(0)).toBe('measured');
    });

    it('distinguishes no runs yet from a measured zero', () => {
        expect(runsSource(0)).toBe('empty');
        expect(runsSource(1)).toBe('measured');
    });

    it('describes event age at useful scales', () => {
        const now = Date.parse('2026-11-17T12:00:00Z');
        expect(lastEventAge(null, now)).toBeNull();
        expect(lastEventAge('2026-11-17T11:59:56Z', now)).toBe('4s ago');
        expect(lastEventAge('2026-11-17T11:57:00Z', now)).toBe('3m ago');
        expect(lastEventAge('2026-11-17T09:00:00Z', now)).toBe('3h ago');
        expect(lastEventAge('2026-11-15T12:00:00Z', now)).toBe('2d ago');
    });
});
