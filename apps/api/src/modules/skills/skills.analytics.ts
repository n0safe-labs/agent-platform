/** Parsing and aggregation of `agent.skills` job events: no database access, so the grammar is testable. */

export interface SkillUsageEvent {
    jobId: string;
    /** ISO timestamp. */
    createdAt: string;
    repository: string | null;
    message: string | null;
    payload?: Record<string, unknown> | null;
}

export interface SkillUsageRow {
    key: string;
    /** Prompt inclusions inside the window. */
    count: number;
    /** Distinct jobs that included the skill. */
    jobs: number;
    lastUsed: string;
    repositories: string[];
}

const PROMPT_MESSAGE = /in the prompt:\s*(.+)$/i;

/** Payload `skills` wins when present; older events only carry the comma-separated message list. */
export function skillKeysOf(event: Pick<SkillUsageEvent, 'message' | 'payload'>): string[] {
    const fromPayload = event.payload?.skills;
    if (Array.isArray(fromPayload)) {
        return [...new Set(fromPayload.filter((key): key is string => typeof key === 'string').map((key) => key.trim()).filter(Boolean))];
    }
    const match = PROMPT_MESSAGE.exec(event.message ?? '');
    if (!match) return [];
    return [...new Set((match[1] ?? '').split(',').map((key) => key.trim()).filter(Boolean))];
}

/** Per-skill counts, last use and repositories, most used first then alphabetically. */
export function summariseSkillUsage(events: readonly SkillUsageEvent[]): SkillUsageRow[] {
    const totals = new Map<string, { count: number; jobs: Set<string>; lastUsed: string; repositories: Set<string> }>();
    for (const event of events) {
        const keys = skillKeysOf(event);
        if (!keys.length) continue;
        const usedAt = new Date(event.createdAt);
        if (Number.isNaN(usedAt.getTime())) continue;
        for (const key of keys) {
            const entry = totals.get(key) ?? { count: 0, jobs: new Set<string>(), lastUsed: event.createdAt, repositories: new Set<string>() };
            entry.count += 1;
            entry.jobs.add(event.jobId);
            if (usedAt.getTime() > new Date(entry.lastUsed).getTime()) entry.lastUsed = event.createdAt;
            if (event.repository) entry.repositories.add(event.repository);
            totals.set(key, entry);
        }
    }
    return [...totals.entries()]
        .map(([key, entry]) => ({ key, count: entry.count, jobs: entry.jobs.size, lastUsed: entry.lastUsed, repositories: [...entry.repositories].sort() }))
        .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
}
