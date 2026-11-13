import { describe, expect, it } from 'vitest';
import { aggregateUsage } from './usage-aggregate';

const now = new Date('2026-03-31T12:00:00Z');

describe('aggregateUsage', () => {
    const rows = [
        { day: '2026-03-31', feature: 'knowledge_search', jobKey: 'a', count: 3 },
        { day: '2026-03-30', feature: 'knowledge_search', jobKey: 'b', count: 2 },
        { day: '2026-03-20', feature: 'knowledge_search', jobKey: 'a', count: 5 },
        { day: '2026-03-25', feature: 'ext:x:t', jobKey: '', count: 1 },
        { day: '2026-01-01', feature: 'old', jobKey: 'z', count: 9 },
    ];
    it('computes 7d/30d uses, distinct jobs and last use, ignoring older rows', () => {
        const { features } = aggregateUsage(rows, now);
        expect(features.map((f) => f.feature)).toEqual(['knowledge_search', 'ext:x:t']);
        expect(features[0]).toEqual({ feature: 'knowledge_search', uses7d: 5, uses30d: 10, jobs30d: 2, lastUsedAt: '2026-03-31T00:00:00.000Z' });
        expect(features[1]).toMatchObject({ uses7d: 1, uses30d: 1, jobs30d: 0 });
    });
    it('returns 30 ascending days, zero-filled', () => {
        const { days } = aggregateUsage(rows, now);
        expect(days).toHaveLength(30);
        expect(days[0].day).toBe('2026-03-02');
        expect(days[29]).toEqual({ day: '2026-03-31', total: 3 });
        expect(days.find((d) => d.day === '2026-03-20')?.total).toBe(5);
        expect(days.find((d) => d.day === '2026-03-10')?.total).toBe(0);
    });
});
