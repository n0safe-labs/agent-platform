export interface UsageRow {
    day: string;
    feature: string;
    jobKey: string;
    count: number;
}

export interface FeatureUsage {
    feature: string;
    uses7d: number;
    uses30d: number;
    jobs30d: number;
    lastUsedAt: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function dayOf(date: Date): string {
    return date.toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` of the day `back` days before `now` (UTC). */
export function dayBefore(now: Date, back: number): string {
    return dayOf(new Date(now.getTime() - back * DAY_MS));
}

/** Per-feature totals (7 and 30 days, distinct jobs over 30 days, last use) and 30 daily totals, oldest first. Pure. */
export function aggregateUsage(rows: readonly UsageRow[], now: Date = new Date()): { features: FeatureUsage[]; days: Array<{ day: string; total: number }> } {
    const from30 = dayBefore(now, 29);
    const from7 = dayBefore(now, 6);
    const byFeature = new Map<string, { uses7d: number; uses30d: number; jobs: Set<string>; last: string | null }>();
    const byDay = new Map<string, number>();
    for (let back = 29; back >= 0; back--) byDay.set(dayBefore(now, back), 0);
    for (const row of rows) {
        if (row.day < from30 || !byDay.has(row.day)) continue;
        byDay.set(row.day, (byDay.get(row.day) ?? 0) + row.count);
        const entry = byFeature.get(row.feature) ?? { uses7d: 0, uses30d: 0, jobs: new Set<string>(), last: null };
        entry.uses30d += row.count;
        if (row.day >= from7) entry.uses7d += row.count;
        if (row.jobKey) entry.jobs.add(row.jobKey);
        if (!entry.last || row.day > entry.last) entry.last = row.day;
        byFeature.set(row.feature, entry);
    }
    const features = [...byFeature.entries()]
        .map(([feature, entry]) => ({ feature, uses7d: entry.uses7d, uses30d: entry.uses30d, jobs30d: entry.jobs.size, lastUsedAt: entry.last ? `${entry.last}T00:00:00.000Z` : null }))
        .sort((a, b) => b.uses30d - a.uses30d || a.feature.localeCompare(b.feature));
    return { features, days: [...byDay.entries()].map(([day, total]) => ({ day, total })) };
}
