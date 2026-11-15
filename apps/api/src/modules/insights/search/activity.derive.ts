export type ActivityKind = 'failed-job' | 'workflow' | 'approval' | 'schedule';

export interface ActivityNotification {
    id: string;
    kind: ActivityKind;
    title: string;
    detail: string;
    link: string;
    at: string;
    ageSeconds: number;
}

export interface ActivitySources {
    failedJobs: Array<{ id: string; title: string; repository: string; failure: string | null; at: string }>;
    workflows: Array<{ id: string; name: string; status: 'paused' | 'failed' | 'waiting-approval'; scope: string; failure: string | null; at: string }>;
    approvals: Array<{ id: string; title: string; detail: string; link: string; at: string }>;
    schedules: Array<{ id: string; name: string; scope: string; at: string }>;
}

export type ActivityCounts = Record<ActivityKind, number>;

const AGE = (at: string, now: number): number => {
    const millis = Date.parse(at);
    return Number.isNaN(millis) ? 0 : Math.max(0, Math.round((now - millis) / 1000));
};

/**
 * Turns the four sources into one newest-first list. Pure so the ageing, counts and links are tested without a database.
 * Counts always cover every source row (before the display limit), so a filter can say "3 of 12".
 */
export function deriveActivity(sources: ActivitySources, now = Date.now(), limit = 100): { notifications: ActivityNotification[]; counts: ActivityCounts; total: number } {
    const notifications: ActivityNotification[] = [
        ...sources.failedJobs.map((row) => ({
            id: `failed-job:${row.id}`,
            kind: 'failed-job' as const,
            title: `Job failed: ${row.title}`,
            detail: row.failure ? `${row.repository} · ${row.failure}` : row.repository,
            link: `/jobs/${row.id}`,
            at: row.at,
            ageSeconds: AGE(row.at, now),
        })),
        ...sources.workflows.map((row) => {
            const approval = row.status === 'waiting-approval';
            return {
                id: `${approval ? 'workflow-approval' : 'workflow'}:${row.id}`,
                kind: approval ? ('approval' as const) : ('workflow' as const),
                title: `${approval ? 'Workflow waiting for approval' : `Workflow ${row.status}`}: ${row.name}`,
                detail: row.failure ? `${row.scope} · ${row.failure}` : row.scope,
                link: '/workflow-runs',
                at: row.at,
                ageSeconds: AGE(row.at, now),
            };
        }),
        ...sources.approvals.map((row) => ({
            id: `approval:${row.id}`,
            kind: 'approval' as const,
            title: row.title,
            detail: row.detail,
            link: row.link,
            at: row.at,
            ageSeconds: AGE(row.at, now),
        })),
        ...sources.schedules.map((row) => ({
            id: `schedule:${row.id}`,
            kind: 'schedule' as const,
            title: `Schedule is overdue: ${row.name}`,
            detail: row.scope,
            link: '/schedules',
            at: row.at,
            ageSeconds: AGE(row.at, now),
        })),
    ];

    notifications.sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
    const counts: ActivityCounts = { 'failed-job': 0, workflow: 0, approval: 0, schedule: 0 };
    for (const notification of notifications) counts[notification.kind]++;
    return { notifications: notifications.slice(0, Math.max(0, limit)), counts, total: notifications.length };
}
