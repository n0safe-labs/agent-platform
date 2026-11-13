import { describe, expect, it, vi } from 'vitest';
import { SDK_VERSION, parseManifest, type AnyPlugin, type ConfigField, type PluginContext } from '@agent-platform/plugin-sdk';
import { FieldOptionsCache, modelOption, resolveFieldOptions } from './field-options';

const ctx = {} as PluginContext;
const model: ConfigField = { type: 'text', key: 'defaultModel', label: 'Model', options: { from: 'dynamic', search: true } };
const plain: ConfigField = { type: 'text', key: 'prefix', label: 'Prefix' };

function plugin(extra: Record<string, unknown>, kind: 'agent-provider' | 'notifier' = 'agent-provider'): AnyPlugin {
    return {
        manifest: parseManifest({ id: 'fake', kind, name: 'Fake', description: 'd', version: '1', sdk: SDK_VERSION, config: [model, plain] }),
        check: async () => ({ ready: true }),
        ...extra,
    } as unknown as AnyPlugin;
}

describe('resolveFieldOptions', () => {
    it('answers a provider model setting from models(), with the facts the provider knows', async () => {
        const fake = plugin({ models: async () => [{ id: 'm1', label: 'Model one', reasoning: true, contextWindow: 1000, group: 'acme' }, { id: 'm2', label: 'm2' }] });
        const answer = await resolveFieldOptions(fake, ctx, 'defaultModel', undefined);
        expect(answer.error).toBeNull();
        expect(answer.options).toEqual([
            { value: 'm1', label: 'Model one', hint: 'm1', group: 'acme', facts: { reasoning: true, contextWindow: 1000 } },
            { value: 'm2', label: 'm2' },
        ]);
    });

    it('filters by query and drops duplicates', async () => {
        const fake = plugin({ fieldOptions: async () => ({ options: [{ value: 'a', label: 'Alpha' }, { value: 'a', label: 'Again' }, { value: 'b', label: 'Beta' }] }) });
        expect((await resolveFieldOptions(fake, ctx, 'defaultModel', 'alp')).options.map((o) => o.value)).toEqual(['a']);
        expect((await resolveFieldOptions(fake, ctx, 'defaultModel', undefined)).options).toHaveLength(2);
    });

    it('turns a throwing plugin into error text', async () => {
        const fake = plugin({ models: async () => { throw new Error('The API refused the key (401)'); } });
        expect(await resolveFieldOptions(fake, ctx, 'defaultModel', undefined)).toEqual({ options: [], error: 'The API refused the key (401)' });
    });

    it('gives up after the timeout instead of hanging', async () => {
        const fake = plugin({ fieldOptions: () => new Promise(() => undefined) });
        const answer = await resolveFieldOptions(fake, ctx, 'defaultModel', undefined, 20);
        expect(answer.options).toEqual([]);
        expect(answer.error).toMatch(/did not answer/);
    });

    it('passes through a partial list with the plugin\'s own error', async () => {
        const fake = plugin({ fieldOptions: async () => ({ options: [{ value: 'a', label: 'A' }], error: 'Only the first page' }) });
        expect(await resolveFieldOptions(fake, ctx, 'defaultModel', undefined)).toEqual({ options: [{ value: 'a', label: 'A' }], error: 'Only the first page' });
    });

    it('explains unknown settings, settings without a list, and plugins that cannot list', async () => {
        const fake = plugin({ models: async () => [] });
        expect((await resolveFieldOptions(fake, ctx, 'nope', undefined)).error).toMatch(/Unknown setting/);
        expect((await resolveFieldOptions(fake, ctx, 'prefix', undefined)).error).toMatch(/no list of values/);
        const notifier = plugin({}, 'notifier');
        expect((await resolveFieldOptions(notifier, ctx, 'defaultModel', undefined)).error).toMatch(/does not list values/);
    });
});

describe('modelOption', () => {
    it('keeps only what is known', () => {
        expect(modelOption({ id: 'x', label: 'x' })).toEqual({ value: 'x', label: 'x' });
        expect(modelOption({ id: 'x', label: 'X', vision: false, description: 'd' })).toEqual({ value: 'x', label: 'X', hint: 'x', facts: { vision: false, description: 'd' } });
    });
});

describe('FieldOptionsCache', () => {
    it('serves a good answer for a short while, per query, and never caches a failure', async () => {
        let now = 0;
        const cache = new FieldOptionsCache(1000, () => now);
        const load = vi.fn(async () => ({ options: [], error: null }));
        await cache.get('p', 'k', 'Q', load);
        await cache.get('p', 'k', 'q ', load);
        expect(load).toHaveBeenCalledTimes(1);
        await cache.get('p', 'k', 'other', load);
        expect(load).toHaveBeenCalledTimes(2);
        now = 1500;
        await cache.get('p', 'k', 'q', load);
        expect(load).toHaveBeenCalledTimes(3);
        const failing = vi.fn(async () => ({ options: [], error: 'down' }));
        await cache.get('p', 'f', undefined, failing);
        await cache.get('p', 'f', undefined, failing);
        expect(failing).toHaveBeenCalledTimes(2);
    });

    it('forgets a plugin when its settings change', async () => {
        const cache = new FieldOptionsCache(1000, () => 0);
        const load = vi.fn(async () => ({ options: [], error: null }));
        await cache.get('p', 'k', undefined, load);
        cache.forget('p');
        await cache.get('p', 'k', undefined, load);
        expect(load).toHaveBeenCalledTimes(2);
    });
});
