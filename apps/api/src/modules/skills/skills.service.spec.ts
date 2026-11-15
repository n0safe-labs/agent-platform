import { describe, expect, it } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { SkillsService } from './skills.service';

type Row = {
    id: string;
    kind: string;
    scope: string;
    key: string;
    version: number;
    data: Record<string, unknown>;
    createdBy: string | null;
    createdAt: Date;
    updatedAt: Date;
};

const row = (kind: string, scope: string, key: string, version: number, data: Record<string, unknown>): Row => ({
    id: `${kind}:${scope}:${key}:${version}`,
    kind,
    scope,
    key,
    version,
    data,
    createdBy: 'tester',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
});

/** In-memory DocumentsService with the same current/version semantics. */
function fakeDocuments(seed: Row[] = []) {
    const store = [...seed];
    const matching = (kind: string, scope: string, key: string) => store.filter((entry) => entry.kind === kind && entry.scope === scope && entry.key === key).sort((left, right) => right.version - left.version);
    return {
        list: async (kind?: string, scope?: string) => {
            const latest = new Map<string, Row>();
            for (const entry of store) {
                if (kind && entry.kind !== kind) continue;
                if (scope && entry.scope !== scope) continue;
                const address = `${entry.kind}:${entry.scope}:${entry.key}`;
                const previous = latest.get(address);
                if (!previous || entry.version > previous.version) latest.set(address, entry);
            }
            return [...latest.values()];
        },
        get: async (kind: string, scope: string, key: string, version?: number) => {
            const rows = matching(kind, scope, key);
            const found = version ? rows.find((entry) => entry.version === version) : rows[0];
            if (!found) throw new NotFoundException(`No ${kind} ${key}`);
            return found;
        },
        versions: async (kind: string, scope: string, key: string) => matching(kind, scope, key),
        put: async (kind: string, scope: string, key: string, data: Record<string, unknown>) => {
            const version = (matching(kind, scope, key)[0]?.version ?? 0) + 1;
            const created = row(kind, scope, key, version, data);
            store.push(created);
            return created;
        },
        remove: async (kind: string, scope: string, key: string) => {
            const before = store.length;
            for (let index = store.length - 1; index >= 0; index--) {
                const entry = store[index]!;
                if (entry.kind === kind && entry.scope === scope && entry.key === key) store.splice(index, 1);
            }
            return before - store.length;
        },
        store,
    };
}

const skill = (over: Record<string, unknown> = {}) => ({
    name: 'Review changes',
    description: 'Checks a change for defects.',
    instructions: 'Read the diff and report defects.',
    enabled: true,
    tags: ['review'],
    surfaces: ['chat', 'job'],
    dependencies: [],
    testCases: [],
    ...over,
});

const build = (seed: Row[] = []) => {
    const documents = fakeDocuments(seed);
    return { service: new SkillsService(documents as never), documents };
};

describe('CRUD', () => {
    it('creates, versions, lists, updates and removes', async () => {
        const { service } = build();
        const created = await service.create('global', 'reviewer', { name: 'Reviewer', description: 'Reviews.', instructions: 'Review.' });
        expect(created).toMatchObject({ key: 'reviewer', scope: 'global', documentVersion: 1, enabled: true, surfaces: ['chat', 'job', 'workflow'], testCases: [] });
        expect((await service.create('global', 'project-helper', { name: 'Helper', description: 'Helps.', instructions: 'Help.' })).key).toBe('project-helper');
        expect((await service.list()).map((entry) => entry.key).sort()).toEqual(['project-helper', 'reviewer']);
        expect((await service.list('github:acme/shop')).map((entry) => entry.key).sort()).toEqual(['project-helper', 'reviewer']);

        const updated = await service.update('global', 'reviewer', { instructions: 'Review harder.' });
        expect(updated).toMatchObject({ documentVersion: 2, instructions: 'Review harder.' });
        expect(await service.versions('global', 'reviewer')).toHaveLength(2);

        expect(await service.remove('global', 'reviewer')).toBe(2);
        await expect(service.get('global', 'reviewer')).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.remove('global', 'reviewer')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects duplicates and invalid definitions', async () => {
        const { service } = build();
        await service.create('global', 'reviewer', { name: 'Reviewer', description: 'Reviews.', instructions: 'Review.' });
        await expect(service.create('global', 'reviewer', { name: 'Again', description: 'Again.', instructions: 'Again.' })).rejects.toBeInstanceOf(ConflictException);
        await expect(service.create('global', 'Bad Key', { name: 'Bad', description: 'Bad.', instructions: 'Bad.' })).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.create('global', 'blank', { name: '', description: 'D', instructions: 'I' })).rejects.toThrow('name');
        await expect(service.create('global', 'empty', { name: 'N', description: 'D', instructions: '   ' })).rejects.toThrow('instructions');
    });

    it('removes a project binding with its project skill', async () => {
        const { service, documents } = build([row('skill-binding', 'github:acme/shop', 'local', 1, { version: null, enabled: true, priority: 0 })]);
        await service.create('github:acme/shop', 'local', { name: 'Local', description: 'Local.', instructions: 'Do local work.' });
        await service.remove('github:acme/shop', 'local');
        expect(documents.store.filter((entry) => entry.kind === 'skill-binding')).toHaveLength(0);
    });
});

describe('duplicate', () => {
    it('copies the current definition to a new key and refuses collisions', async () => {
        const { service } = build();
        await service.create('global', 'reviewer', { name: 'Reviewer', description: 'Reviews.', instructions: 'v1' });
        await service.update('global', 'reviewer', { instructions: 'v2' });

        const copy = await service.duplicate('global', 'reviewer', 'reviewer-copy');
        expect(copy).toMatchObject({ key: 'reviewer-copy', scope: 'global', documentVersion: 1, instructions: 'v2', name: 'Reviewer' });

        await expect(service.duplicate('global', 'reviewer', 'reviewer-copy')).rejects.toBeInstanceOf(ConflictException);

        const other = await service.duplicate('global', 'reviewer', 'reviewer', 'github:acme/shop');
        expect(other).toMatchObject({ key: 'reviewer', scope: 'github:acme/shop', instructions: 'v2' });

        await expect(service.duplicate('global', 'missing', 'anything')).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.duplicate('global', 'reviewer', 'Bad Key')).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.duplicate('global', 'reviewer', 'blank-scope', '  ')).rejects.toBeInstanceOf(BadRequestException);
    });
});

describe('bindings', () => {
    it('pins a version, disables per project and keeps the pin on toggle', async () => {
        const { service } = build();
        await service.create('global', 'reviewer', { name: 'Reviewer', description: 'Reviews.', instructions: 'v1' });
        await service.update('global', 'reviewer', { instructions: 'v2' });

        const pinned = await service.bind('github:acme/shop', 'reviewer', { version: 1 });
        expect(pinned).toMatchObject({ key: 'reviewer', scope: 'github:acme/shop', version: 1, enabled: true, priority: 0 });
        const disabled = await service.setEnabled('github:acme/shop', 'reviewer', false);
        expect(disabled).toMatchObject({ version: 1, enabled: false });
        expect(await service.listBindings('github:acme/shop')).toHaveLength(1);

        await expect(service.bind('github:acme/shop', 'reviewer', { version: 9 })).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.bind('github:acme/shop', 'reviewer', { version: 0 })).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.setEnabled('github:acme/shop', 'missing', true)).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.bind('global', 'reviewer', {})).rejects.toThrow('project scope');
        expect(await service.unbind('github:acme/shop', 'reviewer')).toBe(2);
    });
});

describe('resolution', () => {
    it('prefers the project definition, closes dependencies and orders them first', async () => {
        const { service } = build([
            row('skill', 'global', 'base', 1, skill({ name: 'Base', instructions: 'Base.' })),
            row('skill', 'global', 'app', 1, skill({ name: 'App', instructions: 'App v1.', dependencies: [{ type: 'skill', key: 'base' }] })),
            row('skill', 'github:acme/shop', 'app', 2, skill({ name: 'App', instructions: 'App v2.', dependencies: [{ type: 'skill', key: 'base' }, { type: 'tool', name: 'repo' }] })),
            row('skill-binding', 'github:acme/shop', 'app', 1, { version: 2, enabled: true, priority: 0 }),
        ]);
        const resolved = await service.resolve('github:acme/shop');
        expect(resolved.conflicts).toEqual([]);
        expect(resolved.missing).toEqual([]);
        expect(resolved.skills.map((entry) => entry.key)).toEqual(['base', 'app']);
        expect(resolved.skills[1]).toMatchObject({ scope: 'github:acme/shop', version: 2, instructions: 'App v2.' });
    });

    it('reports missing, disabled and cyclic dependencies', async () => {
        const { service } = build([
            row('skill', 'global', 'root', 1, skill({ name: 'Root', dependencies: [{ type: 'skill', key: 'gone' }, { type: 'skill', key: 'off' }, { type: 'skill', key: 'a' }] })),
            row('skill', 'global', 'off', 1, skill({ name: 'Off' })),
            row('skill', 'global', 'a', 1, skill({ name: 'A', dependencies: [{ type: 'skill', key: 'b' }] })),
            row('skill', 'global', 'b', 1, skill({ name: 'B', dependencies: [{ type: 'skill', key: 'a' }] })),
            row('skill-binding', 'github:acme/shop', 'off', 1, { version: null, enabled: false, priority: 0 }),
        ]);
        const resolved = await service.resolve('github:acme/shop');
        expect(resolved.missing).toEqual(['skill:gone']);
        expect(resolved.conflicts.map((conflict) => conflict.type).sort()).toEqual(['cycle', 'disabled']);
        expect(resolved.skills.map((entry) => entry.key)).not.toContain('off');
    });

    it('reports a dependency that needs another version', async () => {
        const { service } = build([
            row('skill', 'global', 'x', 1, skill({ name: 'X' })),
            row('skill', 'global', 'x', 2, skill({ name: 'X' })),
            row('skill', 'global', 'y', 1, skill({ name: 'Y', dependencies: [{ type: 'skill', key: 'x', version: 1 }] })),
        ]);
        const resolved = await service.resolve('github:acme/shop');
        expect(resolved.conflicts).toEqual([{ type: 'version', key: 'x', message: '“x” is required at versions 2 and 1.' }]);
    });
});

describe('autocomplete and markdown', () => {
    it('filters by surface, honours disabled bindings and ranks matches', async () => {
        const { service } = build([
            row('skill', 'global', 'reviewer', 1, skill({ name: 'Reviewer', tags: ['code'] })),
            row('skill', 'global', 'writer', 1, skill({ name: 'Release writer', description: 'Writes release notes.', tags: ['release'], surfaces: ['workflow'] })),
            row('skill-binding', 'github:acme/shop', 'reviewer', 1, { version: null, enabled: false, priority: 0 }),
        ]);
        expect(await service.autocomplete('github:acme/shop', '', 'chat')).toEqual([]);
        const workflow = await service.autocomplete('github:acme/shop', 'release', 'workflow');
        expect(workflow.map((entry) => entry.key)).toEqual(['writer']);
        expect((await service.autocomplete('github:acme/shop', 'rel'))[0]?.key).toBe('writer');
    });

    it('imports and exports SKILL.md, preserving local test cases', async () => {
        const { service } = build();
        const markdown = ['---', 'name: Reviewer', 'description: Reviews changes.', 'tags: [code, review]', 'surfaces: [chat]', 'dependencies:', '  - skill:security@2', '  - tool:repo', '---', '', 'Read the diff.'].join('\n');
        const imported = await service.importMarkdown('global', 'reviewer', markdown);
        expect(imported).toMatchObject({ name: 'Reviewer', surfaces: ['chat'], dependencies: [{ type: 'skill', key: 'security', version: 2 }, { type: 'tool', name: 'repo' }] });

        await service.update('global', 'reviewer', { testCases: [{ name: 'mentions risk', task: 'Review a diff', expected: { contains: ['risk'] } }] });
        const changed = await service.importMarkdown('global', 'reviewer', markdown.replace('Reviews changes.', 'Reviews changes carefully.'));
        expect(changed.description).toBe('Reviews changes carefully.');
        expect(changed.testCases).toEqual([{ name: 'mentions risk', task: 'Review a diff', expected: { contains: ['risk'] } }]);

        const exported = await service.exportMarkdown('global', 'reviewer');
        expect(exported).toContain('name: Reviewer');
        expect(exported).toContain('  - skill:security@2');
        expect(exported).toContain('Read the diff.');
        await expect(service.importMarkdown('global', 'broken', 'no front matter')).rejects.toBeInstanceOf(BadRequestException);
    });
});
