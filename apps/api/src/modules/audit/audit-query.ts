/**
 * Audit query and export, without I/O.
 *
 * The repository gives rows from four tables with different shapes; this module is the single place that filters,
 * orders, counts and serializes them, so the page and the CSV always agree.
 */
import type { AuditEntry, AuditKind, AuditQuery } from '@agent-platform/api-contracts/modules/audit';

const KINDS: readonly AuditKind[] = ['grant', 'tool-call', 'policy-change', 'approval'];

export interface AuditQueryOptions extends Omit<AuditQuery, 'limit' | 'offset'> {
    limit?: number;
    offset?: number;
}

const time = (value: string | undefined): number | null => {
    if (!value) return null;
    const millis = Date.parse(value);
    return Number.isNaN(millis) ? null : millis;
};

const matches = (entry: AuditEntry, query: AuditQueryOptions, from: number | null, to: number | null): boolean => {
    if (query.kinds?.length && !query.kinds.includes(entry.kind)) return false;
    if (query.project && entry.project !== query.project) return false;
    if (query.jobId && entry.jobId !== query.jobId) return false;
    if (query.actor && !(entry.actor ?? '').toLowerCase().includes(query.actor.toLowerCase())) return false;
    if (from !== null || to !== null) {
        const at = Date.parse(entry.at);
        if (Number.isNaN(at)) return false;
        if (from !== null && at < from) return false;
        if (to !== null && at > to) return false;
    }
    if (query.q) {
        const haystack = [entry.summary, entry.project, entry.actor ?? '', entry.kind].join(' ').toLowerCase();
        if (!haystack.includes(query.q.toLowerCase())) return false;
    }
    return true;
};

/** Filter, count every match, then take the requested page. Counts cover all matches, not just the page. */
export function queryAudit(entries: readonly AuditEntry[], query: AuditQueryOptions = {}): { entries: AuditEntry[]; total: number; counts: Record<AuditKind, number> } {
    const from = time(query.from);
    const to = time(query.to);
    const matched = entries.filter((entry) => matches(entry, query, from, to)).sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
    const counts: Record<AuditKind, number> = { grant: 0, 'tool-call': 0, 'policy-change': 0, approval: 0 };
    for (const entry of matched) counts[entry.kind] += 1;
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.max(1, query.limit ?? 50);
    return { entries: matched.slice(offset, offset + limit), total: matched.length, counts };
}

const ESCAPE = (value: unknown): string => {
    const text = typeof value === 'string' ? value : value === null || value === undefined ? '' : JSON.stringify(value);
    // A spreadsheet would run a leading =, +, - or @ as a formula; prefix it so exported text stays text.
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
};

const COLUMNS: Array<{ header: string; value: (entry: AuditEntry) => unknown }> = [
    { header: 'at', value: (entry) => entry.at },
    { header: 'kind', value: (entry) => entry.kind },
    { header: 'project', value: (entry) => entry.project },
    { header: 'jobId', value: (entry) => entry.jobId ?? '' },
    { header: 'actor', value: (entry) => entry.actor ?? '' },
    { header: 'outcome', value: (entry) => entry.outcome ?? '' },
    { header: 'summary', value: (entry) => entry.summary },
    { header: 'detail', value: (entry) => JSON.stringify(entry.detail) },
];

export function auditCsv(entries: readonly AuditEntry[]): string {
    const lines = [COLUMNS.map((column) => ESCAPE(column.header)).join(',')];
    for (const entry of entries) lines.push(COLUMNS.map((column) => ESCAPE(column.value(entry))).join(','));
    return `${lines.join('\n')}\n`;
}

export function auditFilename(now = new Date()): string {
    return `audit-${now.toISOString().slice(0, 10)}.csv`;
}

export const auditKinds = KINDS;

/** One line for a tool event, from the event's own fields. */
export function describeToolEvent(type: string, payload: Record<string, unknown> | null, message: string | null): { summary: string; outcome: string; tool: string | null } {
    const payloadTool = payload?.toolName ?? payload?.tool ?? payload?.name;
    const tool = typeof payloadTool === 'string' && payloadTool.trim() ? payloadTool.trim().slice(0, 120) : null;
    const payloadOutcome = payload?.outcome;
    const outcome =
        type.endsWith('refused') || type.endsWith('denied') || payloadOutcome === 'denied' || payloadOutcome === 'error'
            ? String(payloadOutcome ?? 'denied')
            : typeof payloadOutcome === 'string'
              ? payloadOutcome
              : 'allowed';
    return { summary: (message ?? `${tool ?? 'tool call'} (${type})`).slice(0, 500), outcome, tool };
}
