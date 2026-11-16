import { describe, expect, it } from 'vitest';
import type { ConfigurationDocument, ConfigurationItem, ConfigurationSection, ConfigurationSectionName } from '@agent-platform/api-contracts/modules/platform-export';
import { UnsupportedSchemaVersionError, applyImportPlan, buildImportPlan, scrubSecrets } from './platform-export.logic';

const item = (key: string, data: Record<string, unknown>, label = key): ConfigurationItem => ({ key, label, data });
const section = (name: ConfigurationSectionName, items: ConfigurationItem[], importable = true): ConfigurationSection => ({
    name,
    label: name,
    importable,
    count: items.length,
    note: null,
    items,
});
const document = (sections: ConfigurationSection[], schemaVersion = 1): ConfigurationDocument => ({
    schemaVersion,
    generatedAt: '2026-11-16T12:00:00.000Z',
    sections,
    redaction: { redacted: [], note: 'test' },
});

const binding = (over: Record<string, unknown> = {}) => ({
    sourcePlugin: 'github',
    sourceScope: 'acme/api',
    codePlugin: 'github',
    codeRepository: 'acme/api',
    baseBranch: 'main',
    enabled: true,
    ...over,
});

const TOKEN = 'ghp_' + 'a'.repeat(30);

describe('secret scrubbing', () => {
    it('removes fields by name, by value shape, and inside arrays', () => {
        const result = scrubSecrets({
            name: 'acme',
            apiKey: 'x',
            webhookUrl: 'https://hooks.example/secret',
            nested: { token: 'abc', Authorization: `Bearer ${TOKEN}`, keep: 1 },
            headers: { 'X-Api-Key': 'x', 'X-Trace': 'trace-1' },
            notes: ['ok', TOKEN],
            comment: TOKEN,
        });
        expect(result.value).toEqual({
            name: 'acme',
            nested: { keep: 1 },
            headers: { 'X-Trace': 'trace-1' },
            notes: ['ok'],
        });
        expect(result.redacted).toEqual(expect.arrayContaining(['apiKey', 'webhookUrl', 'nested.token', 'nested.Authorization', 'headers.X-Api-Key', 'notes[1]', 'comment']));
    });

    it('leaves ordinary configuration alone', () => {
        expect(scrubSecrets({ cron: '0 9 * * 1-5', variables: { branch: 'main' }, enabled: true })).toEqual({
            value: { cron: '0 9 * * 1-5', variables: { branch: 'main' }, enabled: true },
            redacted: [],
        });
    });
});

describe('version gate', () => {
    it('refuses a version it does not know', () => {
        expect(() => buildImportPlan(document([], 2), {})).toThrow(UnsupportedSchemaVersionError);
        expect(() => buildImportPlan(document([], 0), {})).toThrow(/reads 1/);
        expect(() => buildImportPlan(document([]), {})).not.toThrow();
    });
});

describe('import diff', () => {
    it('marks a missing record as create', () => {
        const plan = buildImportPlan(document([section('bindings', [item('gitlab:team/app', binding({ sourcePlugin: 'gitlab', sourceScope: 'team/app' }))])]), {});
        expect(plan.totals).toEqual({ create: 1, update: 0, skip: 0 });
        expect(plan.sections[0]?.items[0]).toMatchObject({ action: 'create', key: 'gitlab:team/app' });
    });

    it('marks a changed record as update and lists the fields', () => {
        const existing = { bindings: { 'github:acme/api': { ...binding(), enabled: false } } };
        const plan = buildImportPlan(document([section('bindings', [item('github:acme/api', binding({ enabled: true }))])]), existing);
        expect(plan.totals).toEqual({ create: 0, update: 1, skip: 0 });
        expect(plan.sections[0]?.items[0]?.changes).toEqual([{ field: 'enabled', from: false, to: true }]);
    });

    it('skips an unchanged record and says so', () => {
        const existing = { bindings: { 'github:acme/api': binding() } };
        const plan = buildImportPlan(document([section('bindings', [item('github:acme/api', binding())])]), existing);
        expect(plan.totals).toEqual({ create: 0, update: 0, skip: 1 });
        expect(plan.sections[0]?.items[0]?.reason).toBe('Already up to date.');
    });

    it('skips a record that does not fit the import shape', () => {
        const plan = buildImportPlan(document([section('bindings', [item('bad', { sourcePlugin: 'github' })])]), {});
        expect(plan.sections[0]?.items[0]).toMatchObject({ action: 'skip' });
        expect(plan.sections[0]?.items[0]?.reason).toContain('import shape');
    });

    it('never imports an inherited setting', () => {
        const plan = buildImportPlan(
            document([section('settings', [item('global/web.mode', { key: 'web.mode', scope: 'global', value: 'public', source: 'env', stored: false })])]),
            { settings: { 'global/web.mode': { key: 'web.mode', scope: 'global', value: 'off' } } },
        );
        expect(plan.sections[0]?.items[0]).toMatchObject({ action: 'skip' });
        expect(plan.sections[0]?.items[0]?.reason).toContain('Not stored');
    });

    it('reports a review-only section without pretending to import it', () => {
        const plan = buildImportPlan(document([section('projects', [item('github:acme/api', binding()), item('github:acme/web', binding())], false)]), {});
        const [projects] = plan.sections;
        expect(projects).toMatchObject({ importable: false, exported: 2 });
        expect(projects?.items).toEqual([]);
        expect(projects?.note).toContain('by hand');
        expect(plan.totals).toEqual({ create: 0, update: 0, skip: 0 });
    });
});

describe('import apply', () => {
    const doc = document([
        section('bindings', [
            item('github:acme/api', binding({ apiKey: 'sk-' + 'x'.repeat(24) })),
            item('github:acme/web', binding({ sourceScope: 'acme/web', codeRepository: 'acme/web', enabled: false })),
            item('gitlab:team/app', binding({ sourcePlugin: 'gitlab', sourceScope: 'team/app' })),
        ]),
    ]);
    const existing = {
        bindings: {
            'github:acme/api': binding(),
            'github:acme/web': { ...binding({ sourceScope: 'acme/web', codeRepository: 'acme/web', enabled: true }) },
        },
    };

    it('writes only the create and update actions, never a secret', async () => {
        const plan = buildImportPlan(doc, existing);
        expect(plan.totals).toEqual({ create: 1, update: 1, skip: 1 });

        const writes: Array<{ section: string; action: string; key: string; data: Record<string, unknown> }> = [];
        const applied = await applyImportPlan(plan, async (section, action, key, data) => {
            writes.push({ section, action, key, data });
        });

        expect(applied).toEqual({ created: 1, updated: 1, skipped: 1 });
        expect(writes.map((write) => `${write.action}:${write.key}`)).toEqual(['update:github:acme/web', 'create:gitlab:team/app']);
        expect(writes[1]?.data).not.toHaveProperty('apiKey');
        expect(JSON.stringify(writes)).not.toContain('sk-');
        expect(plan.sections[0]?.items[0]?.redacted).toEqual(['apiKey']);
    });

    it('writes nothing for a review-only section', async () => {
        const plan = buildImportPlan(document([section('projects', [item('github:acme/api', binding())], false)]), {});
        let calls = 0;
        const applied = await applyImportPlan(plan, async () => {
            calls += 1;
        });
        expect(calls).toBe(0);
        expect(applied).toEqual({ created: 0, updated: 0, skipped: 0 });
    });
});
