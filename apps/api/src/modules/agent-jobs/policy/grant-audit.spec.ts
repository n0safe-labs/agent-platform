import { describe, expect, it } from 'vitest';
import { grantStatus, grantsCsv, type GrantAuditRow } from './grant-audit';

const row = (patch: Partial<GrantAuditRow> = {}): GrantAuditRow => ({
    id: 'g1',
    scope: 'github:acme/app',
    jobId: 'j1',
    kind: 'web_host',
    payload: { hosts: ['pypi.org'] },
    grantedBy: 'ada',
    expiresAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...patch,
});

describe('grant audit', () => {
    it('tells active, expired and revoked apart', () => {
        const now = new Date('2026-01-10T00:00:00Z');
        expect(grantStatus(row(), now)).toBe('active');
        expect(grantStatus(row({ expiresAt: new Date('2026-01-09T00:00:00Z') }), now)).toBe('expired');
        expect(grantStatus(row({ payload: { hosts: ['a.com'], revokedAt: '2026-01-05T00:00:00Z', revokedBy: 'bo' } }), now)).toBe('revoked');
    });

    it('exports every grant, oldest first, with its status and who revoked it', () => {
        const now = new Date('2026-01-10T00:00:00Z');
        const csv = grantsCsv(
            [
                row({ id: 'new', createdAt: new Date('2026-01-02T00:00:00Z') }),
                row({ id: 'old', createdAt: new Date('2026-01-01T00:00:00Z'), payload: { name: 'NPM_TOKEN', revokedAt: '2026-01-05T00:00:00Z', revokedBy: 'bo' }, kind: 'secret' }),
            ],
            now,
        );
        const lines = csv.trim().split('\n');
        expect(lines[0]).toBe('id,status,kind,scope,job_id,subject,granted_by,expires_at,created_at,revoked_at,revoked_by');
        expect(lines[1]).toContain('old,revoked,secret');
        expect(lines[1]).toContain('the credential NPM_TOKEN');
        expect(lines[1]).toContain('2026-01-05T00:00:00Z,bo');
        expect(lines[2]).toContain('new,active,web_host');
    });

    it('quotes cells that would break the columns', () => {
        const csv = grantsCsv([row({ scope: 'github:acme/a,b', grantedBy: 'a "quoted" person' })]);
        expect(csv).toContain('"github:acme/a,b"');
        expect(csv).toContain('"a ""quoted"" person"');
    });
});
