import { describe, expect, it } from 'vitest';
import type { EnvService } from '@/config/env/env.module';
import type { PlatformEventsService } from '@/core/events/platform-events.service';
import type { PluginConfigService } from '@/core/plugins/plugin-config.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { BitbucketPlatformPlugin } from './bitbucket/bitbucket.plugin';
import { LinearPlatformPlugin } from './linear/linear.plugin';
import { SlackPlugin } from './slack/slack.plugin';
import { WebhookPlatformPlugin } from './webhook/webhook.plugin';

/** A registry with no storage: `register` only validates the manifest and the shape of the plugin. */
const registry = () => new PluginRegistry({} as EnvService, {} as PluginConfigService, {} as PlatformEventsService);

describe('integration plugins register', () => {
    it('every plugin passes the registry\'s manifest and facet checks', () => {
        for (const plugin of [new SlackPlugin(registry()), new LinearPlatformPlugin(registry()), new BitbucketPlatformPlugin(registry()), new WebhookPlatformPlugin(registry())]) {
            expect(() => registry().register(plugin, 'builtin')).not.toThrow();
        }
    });

    it('ids are unique and do not collide with the built-in webhook notifier', () => {
        const fresh = registry();
        for (const plugin of [new SlackPlugin(fresh), new LinearPlatformPlugin(fresh), new BitbucketPlatformPlugin(fresh), new WebhookPlatformPlugin(fresh)]) {
            fresh.register(plugin, 'builtin');
        }
        expect(fresh.get('inbound-webhook')?.plugin.manifest.kind).toBe('platform');
        expect(fresh.list('platform').map((entry) => entry.plugin.manifest.id)).toEqual(['linear', 'bitbucket', 'inbound-webhook']);
    });
});
