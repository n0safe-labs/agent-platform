/**
 * Approval SLAs and escalation. Pure: pending requests are aged against an operator threshold, marked escalated once
 * they pass it, and given an assignee/escalation target. The same evaluation feeds the dashboard and the CSV export.
 */

export const APPROVAL_SLA_STATES = ['ok', 'due-soon', 'breached', 'decided'] as const;
export type ApprovalSlaState = (typeof APPROVAL_SLA_STATES)[number];

export interface ApprovalSlaPolicy {
    /** A pending request is "due-soon" after this many minutes. */
    dueMinutes: number;
    /** It is "breached" (and escalated) after this many minutes. */
    escalateMinutes: number;
    /** Who gets it when it breaches. Defaults to the request's own escalation target. */
    escalationTarget?: string;
}

export interface PendingApproval {
    id: string;
    createdAt: Date | string | number;
    status: 'pending' | 'approved' | 'denied' | string;
    kind: string;
    scope: string;
    jobId?: string | null;
    /** A person already looking at it. */
    assignee?: string | null;
    escalationTarget?: string | null;
}

export interface ApprovalSlaEntry {
    id: string;
    jobId: string | null;
    kind: string;
    scope: string;
    status: string;
    createdAt: string;
    ageMinutes: number;
    state: ApprovalSlaState;
    escalated: boolean;
    assignee: string | null;
    escalationTarget: string | null;
    reason: string;
}

export interface ApprovalSlaReport {
    policy: ApprovalSlaPolicy;
    entries: ApprovalSlaEntry[];
    /** Pending requests past the escalation threshold. */
    escalated: ApprovalSlaEntry[];
}

const MINUTE = 60_000;
const time = (value: PendingApproval['createdAt']): number => {
    const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) throw new TypeError('approval createdAt must be a valid date');
    return ms;
};

const minutes = (value: number, label: string): number => {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`${label} must be a non-negative number of minutes`);
    return value;
};

/** Ages every request. Decided requests keep their age but are never escalated. */
export function evaluateApprovalSla(rows: readonly PendingApproval[], policy: ApprovalSlaPolicy, now: number = Date.now()): ApprovalSlaReport {
    const due = minutes(policy.dueMinutes, 'dueMinutes');
    const escalate = Math.max(due, minutes(policy.escalateMinutes, 'escalateMinutes'));
    const entries = rows.map((row) => {
        const created = time(row.createdAt);
        const ageMinutes = Math.max(0, Math.floor((now - created) / MINUTE));
        const pending = row.status === 'pending';
        const breached = pending && ageMinutes >= escalate;
        const state: ApprovalSlaState = !pending ? 'decided' : breached ? 'breached' : ageMinutes >= due ? 'due-soon' : 'ok';
        return {
            id: row.id,
            jobId: row.jobId ?? null,
            kind: row.kind,
            scope: row.scope,
            status: row.status,
            createdAt: new Date(created).toISOString(),
            ageMinutes,
            state,
            escalated: breached,
            assignee: row.assignee ?? null,
            escalationTarget: breached ? (policy.escalationTarget ?? row.escalationTarget ?? null) : (row.escalationTarget ?? null),
            reason:
                !pending
                    ? 'Already decided'
                    : breached
                      ? `Waiting ${ageMinutes} minutes (escalates after ${escalate})`
                      : state === 'due-soon'
                        ? `Waiting ${ageMinutes} minutes (due after ${due})`
                        : `Waiting ${ageMinutes} minutes`,
        };
    });
    return { policy: { dueMinutes: due, escalateMinutes: escalate, escalationTarget: policy.escalationTarget }, entries, escalated: entries.filter((entry) => entry.escalated) };
}

const csvCell = (value: unknown): string => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The audit export: one row per request, including decided ones and the escalation decision. */
export function approvalSlaCsv(report: ApprovalSlaReport): string {
    const header = ['id', 'jobId', 'scope', 'kind', 'status', 'createdAt', 'ageMinutes', 'state', 'escalated', 'assignee', 'escalationTarget', 'reason'];
    const lines = report.entries.map((entry) =>
        [entry.id, entry.jobId, entry.scope, entry.kind, entry.status, entry.createdAt, entry.ageMinutes, entry.state, entry.escalated, entry.assignee, entry.escalationTarget, entry.reason].map(csvCell).join(','),
    );
    return [header.join(','), ...lines].join('\n');
}
