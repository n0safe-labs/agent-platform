import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '@agent-platform/api-contracts/modules/audit';
import { auditCsv, auditFilename, describeToolEvent, queryAudit } from './audit-query';

const entry = (over: Partial<AuditEntry>): AuditEntry => ({
    id: 'e1',
    kind: 'grant',
    at: '2026-11-16T10:00:00.000Z',
    project: 'github:acme/app',
    jobId: 'job-1',
    actor: 'alice',
    summary: 'Granted web_host',
    outcome: 'granted',
    detail: {},
    ...over,
});

const rows: AuditEntry[] = [
    entry({ id: 'g1', kind: 'grant', at: '2026-11-16T10:00:00.000Z' }),
    entry({ id: 't1', kind: 'tool-call', at: '2026-11-16T11:00:00.000Z', summary: 'Denied shell', outcome: 'denied', actor: 'agent' }),
    entry({ id: 'p1', kind: 'policy-change', at: '2026-11-16T09:00:00.000Z', project: 'github:acme/api', summary: 'Setting agents.enabled changed', actor: 'bob' }),
    entry({ id: 'a1', kind: 'approval', at: '2026-11-16T12:00:00.000Z', jobId: 'job-2', summary: 'Approval approved: web_host', actor: 'carol' }),
];

describe('queryAudit', () => {
    it('returns everything newest first with per-kind counts', () => {
        const result = queryAudit(rows);
        expect(result.entries.map((row) => row.id)).toEqual(['a1', 't1', 'g1', 'p1']);
        expect(result.total).toBe(4);
        expect(result.counts).toEqual({ grant: 1, 'tool-call': 1, 'policy-change': 1, approval: 1 });
    });

    it('filters by kind, project, job, actor and free text', () => {
        expect(queryAudit(rows, { kinds: ['tool-call', 'approval'] }).entries.map((row) => row.id)).toEqual(['a1', 't1']);
        expect(queryAudit(rows, { project: 'github:acme/api' }).entries.map((row) => row.id)).toEqual(['p1']);
        expect(queryAudit(rows, { jobId: 'job-2' }).entries.map((row) => row.id)).toEqual(['a1']);
        expect(queryAudit(rows, { actor: 'car' }).entries.map((row) => row.id)).toEqual(['a1']);
        expect(queryAudit(rows, { q: 'denied' }).entries.map((row) => row.id)).toEqual(['t1']);
    });

    it('bounds by date and pages while counting every match', () => {
        const result = queryAudit(rows, { from: '2026-11-16T10:30:00.000Z', limit: 1, offset: 1 });
        expect(result.entries.map((row) => row.id)).toEqual(['t1']);
        expect(result.total).toBe(2);
        expect(queryAudit(rows, { to: '2026-11-16T09:30:00.000Z' }).entries.map((row) => row.id)).toEqual(['p1']);
    });
});

describe('auditCsv', () => {
    it('quotes every cell, escapes quotes and includes a header', () => {
        const csv = auditCsv([entry({ summary: 'Said "no", then yes', detail: { note: 'a\nb' } })]);
        const lines = csv.trimEnd().split('\n');
        expect(lines[0]).toBe('"at","kind","project","jobId","actor","outcome","summary","detail"');
        expect(lines[1]).toContain('"Said ""no"", then yes"');
        expect(lines[1]).toContain('"{""note"":""a\\nb""}"');
    });

    it('keeps a formula-like cell inert', () => {
        expect(auditCsv([entry({ summary: '=HYPERLINK("https://evil")' })])).toContain('"\'=HYPERLINK(""https://evil"")"');
    });

    it('names the file by day', () => {
        expect(auditFilename(new Date('2026-11-16T23:00:00.000Z'))).toBe('audit-2026-11-16.csv');
    });
});

describe('describeToolEvent', () => {
    it('reads the tool, outcome and summary from the event', () => {
        expect(describeToolEvent('agent.tool_audit', { toolName: 'shell', outcome: 'denied' }, null)).toMatchObject({ tool: 'shell', outcome: 'denied' });
        expect(describeToolEvent('agent.tool_refused', { tool: 'shell' }, 'Denied shell').outcome).toBe('denied');
        expect(describeToolEvent('tool.started', { toolName: 'read' }, 'Tool call started').summary).toBe('Tool call started');
        expect(describeToolEvent('agent.action_performed', {}, null).summary).toContain('agent.action_performed');
    });
});
