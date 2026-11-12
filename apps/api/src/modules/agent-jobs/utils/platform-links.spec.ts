import { describe, expect, it } from 'vitest';
import { linkAllows, linksFor, type PlatformLink } from './platform-links';

const link = (over: Partial<PlatformLink>): PlatformLink => ({
    id: 'l1', name: 'x', enabled: true, position: 0, sourcePlugin: null, sourcePattern: null,
    targetPlugin: 'github', targetPattern: '*', capabilities: ['code-read'], roles: [], kinds: [], labels: [], ...over,
});

describe('platform links', () => {
    it('applies by source platform, scope glob, role, kind and labels; disabled links never apply', () => {
        const links = [
            link({ id: 'a', sourcePlugin: 'jira', sourcePattern: 'PROJ' }),
            link({ id: 'b', sourcePlugin: 'jira', sourcePattern: 'OTHER*' }),
            link({ id: 'c', sourcePlugin: 'github' }),
            link({ id: 'd', roles: ['code_reviewer'] }),
            link({ id: 'e', labels: ['Backend'] }),
            link({ id: 'f', enabled: false }),
            link({ id: 'g', kinds: ['pull_request'] }),
        ];
        const ids = (subject: Parameters<typeof linksFor>[1]) => linksFor(links, subject).map((l) => l.id);
        expect(ids({ sourcePlugin: 'jira', scope: 'PROJ', role: 'issue_solver', kind: 'issue', labels: ['backend'] })).toEqual(['a', 'e']);
        expect(ids({ sourcePlugin: 'jira', scope: 'OTHER-2', role: 'code_reviewer', kind: 'pull_request' })).toEqual(['b', 'd', 'g']);
        expect(ids({ sourcePlugin: 'github', scope: 'acme/app' })).toEqual(['c']);
    });

    it('orders by position then id, so the first matching link is deterministic', () => {
        const ordered = linksFor([link({ id: 'z', position: 1 }), link({ id: 'b', position: 0 }), link({ id: 'a', position: 0 })], { sourcePlugin: 'x', scope: 's' });
        expect(ordered.map((l) => l.id)).toEqual(['a', 'b', 'z']);
    });

    it('write covers read, read never covers write, and the target platform and glob must fit', () => {
        const applicable = [
            link({ id: 'r', targetPattern: 'acme/*', capabilities: ['code-read'] }),
            link({ id: 'w', targetPlugin: 'gitlab', targetPattern: 'grp/**', capabilities: ['code-write'] }),
            link({ id: 's', targetPlugin: 'jira', targetPattern: 'PROJ', capabilities: ['sub-issues'] }),
        ];
        expect(linkAllows(applicable, 'code-read', { platform: 'github', scope: 'acme/api' })?.id).toBe('r');
        expect(linkAllows(applicable, 'code-write', { platform: 'github', scope: 'acme/api' })).toBeNull();
        expect(linkAllows(applicable, 'code-read', { platform: 'gitlab', scope: 'grp/sub/proj' })?.id).toBe('w');
        expect(linkAllows(applicable, 'code-write', { platform: 'gitlab', scope: 'grp/sub/proj' })?.id).toBe('w');
        expect(linkAllows(applicable, 'code-read', { platform: 'gitlab', scope: 'other/x' })).toBeNull();
        expect(linkAllows(applicable, 'code-read', { platform: 'github', scope: 'evil/api' })).toBeNull();
        expect(linkAllows(applicable, 'sub-issues', { platform: 'jira', scope: 'PROJ' })?.id).toBe('s');
        expect(linkAllows(applicable, 'sub-issues', { platform: 'github', scope: 'acme/api' })).toBeNull();
    });
});
