import { Global, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PLUGIN_CONFIG_STORAGE, PluginConfigRepository } from './plugin-config.repository';
import { PluginConfigService } from './plugin-config.service';
import { loadExternalPlugins } from './plugin-loader';
import { NoticeService } from './notice.service';
import { PluginInstallerService } from './plugin-installer.service';
import { PluginRegistry } from './plugin-registry.service';
import { PluginsController } from './plugins.controller';
import { CodeGateways, WorkGateways } from './plugin-gateway';
import { isPlatform } from '@agent-platform/plugin-sdk';

/**
 * Plugins (CORE, global): registry, per-plugin configuration, key-value store, event bus. First-party plugins
 * register themselves from their own modules; third-party ones are loaded from PLUGINS_DIR at boot.
 */
@Global()
@Module({
    controllers: [PluginsController],
    providers: [
        WorkGateways,
        CodeGateways,
        PlatformEventsService,
        PluginConfigRepository,
        { provide: PLUGIN_CONFIG_STORAGE, useExisting: PluginConfigRepository },
        PluginConfigService,
        PluginRegistry,
        NoticeService,
        PluginInstallerService,
    ],
    exports: [PlatformEventsService, PluginConfigService, PluginRegistry, NoticeService, PLUGIN_CONFIG_STORAGE, WorkGateways, CodeGateways, PluginInstallerService],
})
export class PluginsModule implements OnApplicationBootstrap {
    private readonly logger = new Logger('Plugins');

    constructor(
        private readonly env: EnvService,
        private readonly registry: PluginRegistry,
    ) {}

    async onApplicationBootstrap(): Promise<void> {
        const dir = this.env.get('PLUGINS_DIR');
        if (dir) {
            const { loaded, errors } = await loadExternalPlugins(dir);
            for (const entry of loaded) {
                try {
                    this.registry.register(entry.plugin, 'external', entry.folder);
                    this.logger.log(`Loaded plugin "${entry.plugin.manifest.id}" from ${entry.source}`);
                } catch (error) {
                    errors.push({ source: entry.source, error: error instanceof Error ? error.message : String(error) });
                }
            }
            for (const error of errors) {
                this.registry.loadErrors.push(error);
                this.logger.warn(`Plugin not loaded (${error.source}): ${error.error}`);
            }
        }
        // Let enabled platforms finish their own start-up (e.g. re-register a webhook URL).
        for (const entry of this.registry.list('platform')) {
            if (!isPlatform(entry.plugin) || !entry.plugin.init) continue;
            try {
                if (await this.registry.isEnabled(entry.plugin.manifest.id)) await entry.plugin.init(await this.registry.context(entry.plugin.manifest.id));
            } catch (error) {
                this.logger.warn(`Plugin "${entry.plugin.manifest.id}" init failed: ${error instanceof Error ? error.message : error}`);
            }
        }
    }
}
