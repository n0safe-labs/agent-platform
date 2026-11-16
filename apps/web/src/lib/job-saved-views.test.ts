import { describe, expect, it } from 'vitest';
import { canManageView, mergeSavedViews, normalizeServerView, type ServerJobView } from './job-saved-views';
import type { SavedView } from './job-list';

const server = (overrides: Partial<ServerJobView> = {}): ServerJobView => ({
    id: 's-1',
    name: 'My failures',
    owner: 'ana',
    shared: true,
    state: 'FAILED',
    repository: '',
    query: '',
    role: '',
    sort: 'createdAt',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
});

const local = (id: string, name: string): SavedView => ({ id, name, state: '', repository: '', query: '', role: '', sort: 'createdAt' });

describe('server saved views', () => {
    it('normalizes what the API returns and drops entries without a name', () => {
        expect(normalizeServerView(server())).toMatchObject({ id: 's-1', name: 'My failures', shared: true });
        expect(normalizeServerView({ ...server(), name: '  ' })).toBeNull();
        expect(normalizeServerView({ ...server(), id: '' })).toBeNull();
        expect(normalizeServerView({ ...server(), shared: 'yes', sort: 'weird' })).toMatchObject({ shared: false, sort: 'createdAt' });
        expect(normalizeServerView(null)).toBeNull();
    });

    it('merges server views first and keeps a local view only when its name is free', () => {
        const merged = mergeSavedViews([server(), server({ id: 's-2', name: 'Mine', shared: false })], [local('l-1', 'My failures'), local('l-2', 'Browser only')]);
        expect(merged.map((view) => view.name)).toEqual(['My failures', 'Mine', 'Browser only']);
        expect(merged[0]).toMatchObject({ id: 's-1', state: 'FAILED' });
    });

    it('lets the owner or an administrator change a view', () => {
        expect(canManageView(server(), 'ana', false)).toBe(true);
        expect(canManageView(server(), 'bob', false)).toBe(false);
        expect(canManageView(server(), 'bob', true)).toBe(true);
        expect(canManageView(server(), null, true)).toBe(false);
    });
});
