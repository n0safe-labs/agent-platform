import { describe, expect, it } from 'vitest';
import {
    authorLabel,
    canMerge,
    clipText,
    expiryLabel,
    expiryOf,
    filterMemories,
    matchedTerms,
    matchesQuery,
    memoryKindLabel,
    memoryScopesForProject,
    mergeMemories,
    projectScopeOf,
    repositoryScopeOf,
    scopeKindOf,
    scopeOptionLabel,
    scopeParts,
    searchTerms,
    type MemoryRecord,
} from './memory';

const memory = (overrides: Partial<MemoryRecord> = {}): MemoryRecord => ({
    id: 'm1',
    scope: 'global',
    kind: 'fact',
    title: 'Staging deploys use make',
    body: 'Run make deploy ENV=staging.',
    tags: ['deploy'],
    author: 'user:sam',
    sourceJobId: null,
    pinned: false,
    uses: 3,
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
});

describe('scopes', () => {
    it('reads the three scope shapes', () => {
        expect(scopeKindOf('global')).toBe('global');
        expect(scopeKindOf('github:acme/web')).toBe('project');
        expect(scopeKindOf('repo:github:acme/web')).toBe('repository');
        expect(scopeParts('repo:github:acme/web')).toEqual({ kind: 'repository', platform: 'github', name: 'acme/web' });
        expect(scopeParts('github:acme/web')).toEqual({ kind: 'project', platform: 'github', name: 'acme/web' });
        expect(scopeParts('global')).toEqual({ kind: 'global', platform: null, name: 'global' });
        expect(scopeOptionLabel('global')).toBe('Organisation (every project)');
        expect(scopeOptionLabel('repo:github:acme/web')).toBe('acme/web · repository');
        expect(projectScopeOf('github', 'acme/web')).toBe('github:acme/web');
        expect(repositoryScopeOf('github', 'acme/web')).toBe('repo:github:acme/web');
        expect(memoryScopesForProject('github', 'acme/web')).toEqual(['global', 'github:acme/web', 'repo:github:acme/web']);
    });
});

describe('labels', () => {
    it('words kinds, authors and long text', () => {
        expect(memoryKindLabel('howto')).toBe('How-to');
        expect(memoryKindLabel('other')).toBe('other');
        expect(authorLabel('agent')).toBe('an agent');
        expect(authorLabel('user:sam')).toBe('sam');
        expect(clipText('short', 20)).toBe('short');
        expect(clipText('a long sentence that must be cut', 15)).toBe('a long…');
    });
});

describe('search', () => {
    it('extracts words and ignores filler', () => {
        expect(searchTerms('How do we deploy the staging API?')).toEqual(['deploy', 'staging', 'api']);
    });

    it('matches all query words across title, body and tags', () => {
        const entry = memory();
        expect(matchesQuery(entry, 'staging deploy')).toBe(true);
        expect(matchesQuery(entry, 'staging production')).toBe(false);
        expect(matchesQuery(entry, '')).toBe(true);
        expect(matchedTerms(entry, 'deploy production staging')).toEqual(['deploy', 'staging']);
    });

    it('filters by scope, kind, query and expiry', () => {
        const now = new Date('2026-02-01T00:00:00.000Z').getTime();
        const rows = [
            memory({ id: 'a' }),
            memory({ id: 'b', scope: 'github:acme/web', kind: 'decision', title: 'Use pnpm', body: 'pnpm only', tags: [] }),
            memory({ id: 'c', kind: 'pitfall', expiresAt: '2026-01-20T00:00:00.000Z' }),
            memory({ id: 'd', kind: 'howto', expiresAt: '2026-02-05T00:00:00.000Z' }),
        ];
        expect(filterMemories(rows, { scope: 'github:acme/web' }, now).map((row) => row.id)).toEqual(['b']);
        expect(filterMemories(rows, { kind: 'pitfall' }, now).map((row) => row.id)).toEqual(['c']);
        expect(filterMemories(rows, { query: 'pnpm' }, now).map((row) => row.id)).toEqual(['b']);
        expect(filterMemories(rows, { expiry: 'expired' }, now).map((row) => row.id)).toEqual(['c']);
        expect(filterMemories(rows, { expiry: 'near' }, now).map((row) => row.id)).toEqual(['c', 'd']);
        expect(filterMemories(rows, {}, now)).toHaveLength(4);
    });
});

describe('expiry', () => {
    const now = new Date('2026-02-01T12:00:00.000Z').getTime();

    it('classifies none, active, near and expired', () => {
        expect(expiryOf({}, now)).toEqual({ state: 'none', days: null });
        expect(expiryOf({ expiresAt: '2026-03-01T12:00:00.000Z' }, now)).toEqual({ state: 'active', days: 28 });
        expect(expiryOf({ expiresAt: '2026-02-05T12:00:00.000Z' }, now)).toEqual({ state: 'near', days: 4 });
        expect(expiryOf({ expiresAt: '2026-01-30T12:00:00.000Z' }, now)).toEqual({ state: 'expired', days: 2 });
        expect(expiryOf({ expiresAt: 'not a date' }, now)).toEqual({ state: 'none', days: null });
    });

    it('words the expiry', () => {
        expect(expiryLabel({}, now)).toBe('No expiry');
        expect(expiryLabel({ expiresAt: '2026-01-30T12:00:00.000Z' }, now)).toBe('Expired 2 days ago');
        expect(expiryLabel({ expiresAt: '2026-02-05T12:00:00.000Z' }, now)).toBe('Expires in 4 days');
        expect(expiryLabel({ expiresAt: '2026-02-02T00:00:00.000Z' }, now)).toBe('Expires within a day');
    });
});

describe('merge', () => {
    it('refuses to merge across scopes or with itself', () => {
        expect(canMerge(memory(), memory({ id: 'm1' }))).toEqual({ ok: false, reason: 'Pick two different memories.' });
        expect(canMerge(memory(), memory({ id: 'm2', scope: 'github:acme/web' })).ok).toBe(false);
        expect(mergeMemories(memory(), memory({ id: 'm2', scope: 'repo:github:acme/web' }))).toBeNull();
        expect(canMerge(memory(), memory({ id: 'm2' }))).toEqual({ ok: true });
    });

    it('unites bodies, tags and pins, and follows the longer body for kind', () => {
        const merged = mergeMemories(
            memory({ id: 'a', title: 'Deploy', body: 'Run make deploy.', tags: ['deploy', 'staging'], pinned: true }),
            memory({ id: 'b', kind: 'decision', title: 'Deploy to staging', body: 'Run make deploy ENV=staging and check the health page.', tags: ['staging', 'ops'] }),
        );
        expect(merged).not.toBeNull();
        expect(merged?.scope).toBe('global');
        expect(merged?.kind).toBe('decision');
        expect(merged?.title).toBe('Deploy to staging');
        expect(merged?.body).toBe('Run make deploy.\n\nRun make deploy ENV=staging and check the health page.');
        expect(merged?.tags).toEqual(['deploy', 'staging', 'ops']);
        expect(merged?.pinned).toBe(true);
    });

    it('caps the body and tags at the API limits', () => {
        const merged = mergeMemories(
            memory({ id: 'a', body: 'x'.repeat(1000), tags: ['a', 'b', 'c'] }),
            memory({ id: 'b', body: 'y'.repeat(1000), tags: ['d', 'e', 'f', 'g'] }),
        );
        expect(merged?.body.length).toBeLessThanOrEqual(1500);
        expect(merged?.body.endsWith('…')).toBe(true);
        expect(merged?.tags).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    });
});
