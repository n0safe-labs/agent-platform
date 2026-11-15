import { describe, expect, it } from 'vitest';
import { coverageFilter, coverageState, type CoverageItem } from './coverage';

const item = (overrides: Partial<CoverageItem>): CoverageItem => ({
    id: 'p',
    title: 'Board',
    owner: 'acme',
    platformName: 'GitHub',
    policy: null,
    ...overrides,
});

const items: CoverageItem[] = [
    item({ id: 'a', title: 'Platform bugs', policy: { enabled: true, overrides: {} } }),
    item({ id: 'b', title: 'Docs', policy: { enabled: true, overrides: { requireLabels: ['ready'] } } }),
    item({ id: 'c', title: 'Legacy', policy: { enabled: false, overrides: {} } }),
    item({ id: 'd', title: 'Inherits', owner: 'globex' }),
];

describe('coverage state', () => {
    it('distinguishes an overlay, a narrowing overlay and none', () => {
        expect(coverageState(items[0]!)).toBe('policy');
        expect(coverageState(items[1]!)).toBe('exception');
        expect(coverageState(items[2]!)).toBe('exception');
        expect(coverageState(items[3]!)).toBe('none');
    });
});

describe('coverage filter', () => {
    it('counts every state before the state filter is applied', () => {
        const result = coverageFilter(items);
        expect(result.counts).toEqual({ policy: 1, exception: 2, none: 1, total: 4 });
        expect(result.rows).toHaveLength(4);
    });

    it('searches title, owner and platform', () => {
        expect(coverageFilter(items, { query: 'docs' }).rows.map((row) => row.id)).toEqual(['b']);
        expect(coverageFilter(items, { query: 'globex' }).rows.map((row) => row.id)).toEqual(['d']);
        expect(coverageFilter(items, { query: '  GITHUB ' }).counts.total).toBe(4);
    });

    it('filters the search matches by state and keeps counts honest', () => {
        const result = coverageFilter(items, { state: 'exception' });
        expect(result.rows.map((row) => row.id)).toEqual(['b', 'c']);
        expect(result.counts).toEqual({ policy: 1, exception: 2, none: 1, total: 4 });
        expect(coverageFilter(items, { query: 'inherits', state: 'exception' })).toEqual({
            rows: [],
            counts: { policy: 0, exception: 0, none: 1, total: 1 },
        });
    });
});
