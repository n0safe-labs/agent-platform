import { describe, expect, it } from 'vitest';
import { ACCESS_META, assistantToolNames, permissionCounts, permissionLabel, permissionRows, permissionTone, toolAccess, toolPermission, type ObservedToolCall } from './assistant-permissions';

describe('tool permission explanation', () => {
    it('says a lookup needs nothing and touches nothing', () => {
        const permission = toolPermission('list_pull_requests', { repository: 'N0SAFE/deployer' });
        expect(permission.access).toBe('read');
        expect(permission.title).toContain('no approval');
        expect(permission.grant).toContain('Nothing to grant');
        expect(permission.requestHref).toBeNull();
    });

    it('explains the work a start tool spends and how to stop it', () => {
        const permission = toolPermission('start_review', { repository: 'N0SAFE/deployer' });
        expect(permission.access).toBe('write');
        expect(permission.why).toContain('worker run');
        expect(permission.touches).toContain('N0SAFE/deployer');
        expect(permission.grant).toContain('allowed it by asking');
        expect(permission.deny).toContain('cancel the job');
    });

    it('marks administrator tools and gives a direct request page', () => {
        const permission = toolPermission('cancel_job', { id: '11111111-1111-1111-1111-111111111111' });
        expect(permission.access).toBe('admin');
        expect(permission.requestHref).toBe('/requests');
        expect(permission.requestLabel).toContain('Request');
        expect(toolAccess('save_environment')).toBe('admin');
    });

    it('treats an unknown read tool as read and never as dangerous', () => {
        expect(toolAccess('get_checks')).toBe('read');
        expect(toolAccess('something_new')).toBe('read');
        expect(toolPermission('something_new').access).toBe('read');
    });
});

describe('permission dashboard rows', () => {
    const call = (name: string, overrides: Partial<ObservedToolCall> = {}): ObservedToolCall => ({ name, status: 'ok', args: {}, error: null, card: null, ...overrides });

    it('labels the three access levels consistently', () => {
        expect(permissionLabel('read')).toBe(ACCESS_META.read.label);
        expect(permissionLabel('write')).toBe('Starts work');
        expect(permissionLabel('admin')).toBe('Administrators only');
        expect(permissionTone('admin')).toBe('err');
        expect(permissionTone('write')).toBe('warn');
    });

    it('lists the assistant tools by access, read first and admin last', () => {
        const names = assistantToolNames();
        const firstAdmin = names.findIndex((entry) => entry.access === 'admin');
        expect(names.slice(0, firstAdmin).every((entry) => entry.access !== 'admin')).toBe(true);
        expect(names.some((entry) => entry.name === 'start_review' && entry.access === 'write')).toBe(true);
    });

    it('dedupes calls, surfaces a refusal and blocks an administrator tool for a member', () => {
        const rows = permissionRows(
            [call('find_projects'), call('find_projects', { status: 'error', error: 'lookup failed' }), call('cancel_job', { card: { type: 'refused', reason: 'Only administrators can cancel jobs.' } }), call('remember')],
            { isAdmin: false },
        );
        expect(rows.map((row) => row.name)).toContain('find_projects');
        expect(rows.filter((row) => row.name === 'find_projects')).toHaveLength(1);
        expect(rows.find((row) => row.name === 'find_projects')).toMatchObject({ blocked: false, failed: null, reason: null });
        expect(rows.find((row) => row.name === 'cancel_job')).toMatchObject({ access: 'admin', blocked: true, failed: null, reason: 'Only administrators can cancel jobs.', requestHref: '/requests' });
        expect(rows.find((row) => row.name === 'remember')).toMatchObject({ blocked: true, reason: expect.stringContaining('administrators'), requestLabel: expect.stringContaining('Request') });
        expect(permissionCounts(rows)).toEqual({ read: 1, write: 0, admin: 2, blocked: 2 });
    });

    it('lets an administrator see the same tools as allowed, and keeps failed read calls honest', () => {
        const rows = permissionRows([call('cancel_job'), call('get_checks', { status: 'error', error: 'GitHub said 403' })], { isAdmin: true });
        expect(rows.find((row) => row.name === 'cancel_job')).toMatchObject({ blocked: false, failed: null, reason: null, requestHref: null });
        expect(rows.find((row) => row.name === 'get_checks')).toMatchObject({ blocked: false, failed: 'GitHub said 403', reason: null, requestHref: null });
    });

    it('does not call an observed error a policy block', () => {
        const rows = permissionRows([call('list_jobs', { status: 'error', error: 'The API timed out' })], { isAdmin: true });
        expect(rows[0]).toMatchObject({ blocked: false, failed: 'The API timed out', reason: null, requestHref: null });
        expect(permissionCounts(rows)).toEqual({ read: 1, write: 0, admin: 0, blocked: 0 });
        expect(rows[0]?.label).toBe('Read-only: no approval needed');
    });
});
