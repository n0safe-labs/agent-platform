import { describe, expect, it } from 'vitest';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { PluginConfigService } from '@/core/plugins/plugin-config.service';
import { defaultHarness } from './default-harness';

function registry() {
    const values = new Map<string, { enabled: boolean; values: Record<string, unknown> }>();
    const storage = {
        find: async (id: string) => (values.has(id) ? { enabled: values.get(id)!.enabled, values: values.get(id)!.values, secretsEnc: {} } : null),
        list: async () => [],
        upsert: async (id: string, input: { enabled?: boolean; values?: Record<string, unknown> }) => {
            const row = values.get(id) ?? { enabled: true, values: {} };
            values.set(id, { enabled: input.enabled ?? row.enabled, values: { ...row.values, ...(input.values ?? {}) } });
        },
        kvGet: async () => null,
        kvSet: async () => undefined,
        kvDelete: async () => undefined,
    };
    const env = { get: () => '' } as never;
    const configs = new PluginConfigService(storage as never);
    const pluginRegistry = new PluginRegistry(env, configs, { emit: () => undefined } as never);
    return { registry: pluginRegistry, configs, values };
}

const ctx = (instructions?: string) => ({ config: { ...(instructions ? { instructions } : {}) } }) as never;

describe('the built-in harness', () => {
    it('is a valid harness plugin with the baseline prompt', () => {
        expect(defaultHarness.manifest).toMatchObject({ id: 'default', kind: 'harness' });
        expect(defaultHarness.systemPrompt(ctx())).toContain('autonomous software engineering agent');
        expect(defaultHarness.systemPrompt(ctx())).toContain('request_information');
    });

    it('appends operator instructions without losing the safety rules', () => {
        const prompt = defaultHarness.systemPrompt(ctx('Prefer tabs over spaces.'));
        expect(prompt).toContain('Do not run git commit');
        expect(prompt).toContain('Additional instructions from the operator:\nPrefer tabs over spaces.');
    });

    it('is the active harness by default and can be switched off', async () => {
        const { registry: plugins, configs } = registry();
        plugins.register(defaultHarness, 'builtin');
        expect((await plugins.agentHarness())?.plugin.manifest.id).toBe('default');

        await configs.setEnabled(defaultHarness.manifest, false, 'me');
        expect(await plugins.agentHarness()).toBeNull();
    });

    it('an added harness wins over the built-in one, a project can name any enabled one, a disabled name falls back', async () => {
        const { registry: plugins, configs } = registry();
        const mine = { ...defaultHarness, manifest: { ...defaultHarness.manifest, id: 'mine', name: 'Mine' } };
        const other = { ...defaultHarness, manifest: { ...defaultHarness.manifest, id: 'other', name: 'Other' } };
        plugins.register(defaultHarness, 'builtin');
        plugins.register(mine, 'external');
        plugins.register(other, 'external');
        expect((await plugins.agentHarness())?.plugin.manifest.id).toBe('mine');
        expect((await plugins.agentHarness('other'))?.plugin.manifest.id).toBe('other');
        expect((await plugins.agentHarness('default'))?.plugin.manifest.id).toBe('default');
        await configs.setEnabled(other.manifest, false, 'me');
        expect((await plugins.agentHarness('other'))?.plugin.manifest.id).toBe('mine');
        expect((await plugins.agentHarness('nope'))?.plugin.manifest.id).toBe('mine');
    });
});
