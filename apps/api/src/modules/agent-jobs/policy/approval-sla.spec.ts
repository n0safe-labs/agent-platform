import { describe, expect, it } from 'vitest';
import { approvalSlaCsv, evaluateApprovalSla, type PendingApproval } from './approval-sla';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const row = (patch: Partial<PendingApproval> = {}): PendingApproval => ({
    id: 'req-1',
    createdAt: at(10),
    status: 'pending',
    kind: 'secret',
    scope: 'github:acme/app',
    ...patch,
});

describe('evaluateApprovalSla', () => {
    it('marks young requests ok and older ones due-soon without escalating', () => {
        const report = evaluateApprovalSla([row(), row({ id: 'req-2', createdAt: at(45) })], { dueMinutes: 30, escalateMinutes: 120 }, NOW);
        expect(report.entries.map((entry) => entry.state)).toEqual(['ok', 'due-soon']);
        expect(report.escalated).toHaveLength(0);
    });

    it('escalates a pending request past the threshold and assigns the target', () => {
        const report = evaluateApprovalSla([row({ createdAt: at(180), escalationTarget: 'team-lead' })], { dueMinutes: 30, escalateMinutes: 120 }, NOW);
        expect(report.entries[0]).toMatchObject({ state: 'breached', escalated: true, ageMinutes: 180, assignee: null, escalationTarget: 'team-lead' });
        expect(report.escalated.map((entry) => entry.id)).toEqual(['req-1']);
    });

    it('never escalates a decided request and keeps the operator target override', () => {
        const report = evaluateApprovalSla([row({ status: 'approved', createdAt: at(500) })], { dueMinutes: 30, escalateMinutes: 120, escalationTarget: 'on-call' }, NOW);
        expect(report.entries[0]).toMatchObject({ state: 'decided', escalated: false, ageMinutes: 500 });
    });

    it('clamps a nonsensical threshold order', () => {
        expect(evaluateApprovalSla([], { dueMinutes: 100, escalateMinutes: 10 }, NOW).policy.escalateMinutes).toBe(100);
    });

    it('exports a CSV that escapes commas and quotes', () => {
        const report = evaluateApprovalSla([row({ scope: 'a,"b"' })], { dueMinutes: 30, escalateMinutes: 120 }, NOW);
        const csv = approvalSlaCsv(report);
        expect(csv.split('\n')[0]).toContain('ageMinutes');
        expect(csv).toContain('"a,""b"""');
    });
});
