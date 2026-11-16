import type { DigestContent, DigestSection, NotificationEntry, NotificationPreferences } from '@agent-platform/api-contracts/modules/notifications';
import { redactSecrets } from '@/core/agent-runtime/utils/redaction';

/** One source row: the project it belongs to and what a person sees. */
export interface DigestSource {
    project: string;
    entry: NotificationEntry;
}

const KINDS = [
    { kind: 'approval', label: 'Waiting for approval' },
    { kind: 'failure', label: 'Jobs that failed' },
    { kind: 'review', label: 'Reviews finished' },
    { kind: 'schedule', label: 'Overdue schedules' },
] as const;
const PER_SECTION = 20;
const MAX_TEXT = 3_500;

const countKey = (kind: DigestSection['kind']) => (kind === 'approval' ? 'approvals' : kind === 'failure' ? 'failures' : kind === 'review' ? 'reviews' : 'schedules') as 'approvals' | 'failures' | 'reviews' | 'schedules';

const headline = (frequency: NotificationPreferences['digest']['frequency'], total: number, user: string): string => {
    const period = frequency === 'weekly' ? 'Weekly' : 'Daily';
    const items = `${total} item${total === 1 ? '' : 's'}`;
    return total ? `${period} notification digest for ${user}: ${items}` : `${period} notification digest for ${user}: nothing needs a look`;
};

/**
 * The digest a person would receive: four fixed sections, newest first, capped so a chat message stays readable. Every
 * string is redacted and nothing but the listed fields can get in, so a secret in a merged source row cannot leak.
 */
export function digestContent(input: {
    user: string;
    frequency: NotificationPreferences['digest']['frequency'];
    windowHours: number;
    sources: readonly DigestSource[];
    generatedAt: Date;
}): DigestContent {
    const counts = { approvals: 0, failures: 0, reviews: 0, schedules: 0 };
    const sections: DigestSection[] = [];
    for (const { kind, label } of KINDS) {
        const rows = input.sources
            .filter((source) => source.entry.kind === kind)
            .sort((left, right) => Date.parse(right.entry.at) - Date.parse(left.entry.at));
        counts[countKey(kind)] = rows.length;
        if (!rows.length) continue;
        sections.push({
            kind,
            label,
            entries: rows.map(({ project, entry }) => ({ ...entry, project, title: redactSecrets(entry.title), detail: redactSecrets(entry.detail) })),
        });
    }
    const total = sections.reduce((sum, section) => sum + section.entries.length, 0);
    const title = headline(input.frequency, total, input.user);
    const lines = [title, ''];
    if (!total) {
        lines.push(`Nothing was waiting, failing, reviewed or overdue in the last ${input.windowHours} hours.`);
    } else {
        lines.push(`Last ${input.windowHours} hours, by project.`);
        for (const section of sections) {
            lines.push('', `${section.label} (${section.entries.length})`);
            for (const entry of section.entries.slice(0, PER_SECTION)) lines.push(`- ${entry.project} · ${entry.title}`);
            if (section.entries.length > PER_SECTION) lines.push(`- …and ${section.entries.length - PER_SECTION} more`);
        }
    }
    return {
        title: redactSecrets(title),
        text: redactSecrets(lines.join('\n')).slice(0, MAX_TEXT),
        generatedAt: input.generatedAt.toISOString(),
        windowHours: input.windowHours,
        counts,
        sections,
    };
}
