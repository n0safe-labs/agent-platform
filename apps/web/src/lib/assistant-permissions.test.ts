import { describe, expect, it } from 'vitest';
import { toolAccess, toolPermission } from './assistant-permissions';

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
