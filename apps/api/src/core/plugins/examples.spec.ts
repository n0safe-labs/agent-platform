import { describe, expect, it } from 'vitest';
import { resolve } from 'path';
import { isExtension, isKnowledge } from '@agent-platform/plugin-sdk';
import { loadPluginFolder } from './plugin-loader';

const examples = resolve(__dirname, '../../../../../examples/plugins');

/** The shipped examples are documentation: they must pass the same validation a real install does. */
describe('example plugins', () => {
    it('the markdown folder knowledge plugin loads and offers index mode', async () => {
        const { plugin } = await loadPluginFolder(resolve(examples, 'knowledge-markdown-folder'));
        expect(isKnowledge(plugin) && Boolean(plugin.sync)).toBe(true);
        expect(plugin.manifest.sourceConfig?.length).toBeGreaterThan(0);
    });

    it('the HTTP wiki knowledge plugin loads and offers live mode', async () => {
        const { plugin } = await loadPluginFolder(resolve(examples, 'knowledge-http-wiki'));
        expect(isKnowledge(plugin) && Boolean(plugin.search)).toBe(true);
    });

    it('the deploy-notes extension loads with its permissions matching what it implements', async () => {
        const { plugin } = await loadPluginFolder(resolve(examples, 'extension-deploy-notes'));
        expect(isExtension(plugin)).toBe(true);
        expect([...(plugin.manifest.permissions ?? [])].sort()).toEqual(['events', 'network', 'prompt', 'tools', 'ui']);
    });
});
