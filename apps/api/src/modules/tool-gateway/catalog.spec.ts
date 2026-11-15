import { describe, expect, it } from 'vitest';
import { ToolCatalog } from './catalog';
import type { ToolDefinition } from './types';

function tool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
    return {
        id: 'repo.read',
        name: 'Read repository file',
        description: 'Read a file from the repository.',
        input: {
            type: 'object',
            required: ['path'],
            properties: {
                path: { type: 'string' },
                mode: { type: 'string', enum: ['text', 'binary'] },
                options: {
                    type: 'object',
                    properties: { recursive: { type: 'boolean' } },
                    additionalProperties: false,
                },
                lines: { type: 'array', items: { type: 'integer' } },
            },
        },
        roles: ['issue_solver', 'code_reviewer'],
        access: 'read',
        deterministic: true,
        timeoutMs: 5_000,
        defaultApproval: 'allow',
        maxOutputBytes: 16_384,
        ...overrides,
    };
}

describe('ToolCatalog', () => {
    it('registers, lists deterministically and resolves tools', () => {
        const catalog = new ToolCatalog([tool({ id: 'repo.write' }), tool({ id: 'repo.read' })]);
        expect(catalog.list().map((entry) => entry.id)).toEqual(['repo.read', 'repo.write']);
        expect(catalog.get('repo.read')?.name).toBe('Read repository file');
        expect(catalog.get('missing')).toBeUndefined();
    });

    it('rejects duplicate ids and invalid metadata', () => {
        const catalog = new ToolCatalog([tool()]);
        expect(() => catalog.register(tool())).toThrow(/already registered/);
        expect(() => new ToolCatalog([tool({ id: 'Bad Id' })])).toThrow(/invalid tool id/);
        expect(() => new ToolCatalog([tool({ timeoutMs: 0 })])).toThrow(/timeoutMs/);
        expect(() => new ToolCatalog([tool({ maxOutputBytes: 1.5 })])).toThrow(/maxOutputBytes/);
        expect(() => new ToolCatalog([tool({ roles: [] })])).toThrow(/at least one role/);
        expect(() => new ToolCatalog([tool({ input: { type: 'string' } })])).toThrow(/object/);
        expect(() => new ToolCatalog([tool({ access: 'other' as never })])).toThrow(/access/);
        expect(() => new ToolCatalog([tool({ defaultApproval: 'maybe' as never })])).toThrow(/default approval/);
    });

    it('freezes registered definitions so callers cannot mutate the catalog', () => {
        const catalog = new ToolCatalog([tool()]);
        const registered = catalog.get('repo.read');
        expect(registered && Object.isFrozen(registered)).toBe(true);
        expect(registered && Object.isFrozen(registered.roles)).toBe(true);
        expect(registered && Object.isFrozen(registered.input)).toBe(true);
        expect(registered && Object.isFrozen(registered.input.properties)).toBe(true);
    });

    it('validates roles and argument shape', () => {
        const catalog = new ToolCatalog([tool()]);
        expect(catalog.validateCall('repo.read', 'issue_solver', { path: 'src/a.ts' })).toMatchObject({ ok: true });
        expect(catalog.validateCall('repo.read', 'investigator', { path: 'src/a.ts' })).toMatchObject({
            ok: false,
            code: 'role-not-allowed',
        });
        expect(catalog.validateCall('missing', 'issue_solver', {})).toMatchObject({ ok: false, code: 'unknown-tool' });
        expect(catalog.validateCall('repo.read', 'issue_solver', {})).toMatchObject({ ok: false, code: 'invalid-args' });
        expect(catalog.validateCall('repo.read', 'issue_solver', { path: 42 })).toMatchObject({
            ok: false,
            code: 'invalid-args',
        });
        expect(catalog.validateCall('repo.read', 'issue_solver', { path: 'a', mode: 'pdf' })).toMatchObject({
            ok: false,
            code: 'invalid-args',
        });
        expect(
            catalog.validateCall('repo.read', 'issue_solver', { path: 'a', options: { recursive: true, extra: 1 } }),
        ).toMatchObject({ ok: false, code: 'invalid-args' });
        expect(catalog.validateCall('repo.read', 'issue_solver', { path: 'a', lines: [1, 'two'] })).toMatchObject({
            ok: false,
            code: 'invalid-args',
        });
    });
});
