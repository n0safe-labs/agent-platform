import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { existsSync } from 'fs';
import { mkdir, rename, rm, writeFile } from 'fs/promises';
import { join, resolve, sep } from 'path';
import { isPlatform, type AnyPlugin } from '@agent-platform/plugin-sdk';
import { EnvService } from '@/config/env/env.module';
import { safeEqual } from '@/core/auth/token';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PluginConfigService } from './plugin-config.service';
import { loadPluginFolder } from './plugin-loader';
import { PluginRegistry } from './plugin-registry.service';

const MAX_PLUGIN_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

/**
 * Installs and removes third-party plugins at runtime.
 *
 * A plugin is code that runs inside the controller with its privileges, so this is an explicit, narrow door:
 * off unless PLUGINS_INSTALL_ENABLED, https only, a single self-contained ES module (at most 2 MB), and the
 * administrator must supply the SHA-256 of the file they reviewed: anything else is refused before it is executed.
 * A freshly installed plugin starts disabled.
 */
@Injectable()
export class PluginInstallerService {
    private readonly logger = new Logger(PluginInstallerService.name);

    constructor(
        private readonly env: EnvService,
        private readonly registry: PluginRegistry,
        private readonly configs: PluginConfigService,
        private readonly events: PlatformEventsService,
    ) {}

    enabled(): boolean {
        return this.env.get('PLUGINS_INSTALL_ENABLED') && Boolean(this.env.get('PLUGINS_DIR'));
    }

    private root(): string {
        if (!this.enabled()) {
            throw new ForbiddenException('Installing plugins from the dashboard is turned off on this server (set PLUGINS_INSTALL_ENABLED=true and PLUGINS_DIR)');
        }
        return resolve(this.env.get('PLUGINS_DIR'));
    }

    private async download(url: URL): Promise<Buffer> {
        let response: Response;
        try {
            response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'follow' });
        } catch {
            throw new BadRequestException('Could not download the plugin');
        }
        if (new URL(response.url || url.href).protocol !== 'https:') throw new BadRequestException('The download was redirected away from https');
        if (!response.ok) throw new BadRequestException(`The download answered ${response.status}`);
        const declared = Number(response.headers.get('content-length') ?? 0);
        if (declared > MAX_PLUGIN_BYTES) throw new BadRequestException('The plugin file is larger than 2 MB');
        const data = Buffer.from(await response.arrayBuffer());
        if (data.length > MAX_PLUGIN_BYTES) throw new BadRequestException('The plugin file is larger than 2 MB');
        if (!data.length) throw new BadRequestException('The plugin file is empty');
        return data;
    }

    async install(input: { url: string; sha256: string }, actor: string): Promise<AnyPlugin> {
        const root = this.root();
        const url = new URL(input.url);
        if (url.protocol !== 'https:') throw new BadRequestException('Plugins can only be downloaded over https');

        const data = await this.download(url);
        const actual = createHash('sha256').update(data).digest('hex');
        // Verified BEFORE anything is executed: a mismatch never reaches `import`.
        if (!safeEqual(actual, input.sha256.toLowerCase())) {
            throw new BadRequestException(`The file does not match the checksum you gave (its SHA-256 is ${actual})`);
        }

        await mkdir(root, { recursive: true });
        const staging = join(root, `.incoming-${randomBytes(6).toString('hex')}`);
        try {
            await mkdir(staging);
            await writeFile(join(staging, 'index.mjs'), data, { mode: 0o640 });
            let loaded;
            try {
                loaded = await loadPluginFolder(staging);
            } catch (error) {
                throw new BadRequestException(`Not a valid plugin: ${error instanceof Error ? error.message : String(error)}`);
            }
            const id = loaded.plugin.manifest.id;
            if (this.registry.get(id)) throw new ConflictException(`A plugin with id "${id}" is already installed`);
            const folder = join(root, id);
            if (existsSync(folder)) throw new ConflictException(`The folder for "${id}" already exists in the plugins directory`);
            await rename(staging, folder);
            this.registry.register(loaded.plugin, 'external', folder);
            // Reviewed code is still unreviewed behaviour: nothing runs until an administrator turns it on.
            await this.configs.setEnabled(loaded.plugin.manifest, false, actor);
            this.events.emit('plugins', id);
            this.logger.log(`Plugin "${id}" installed by ${actor} (sha256 ${actual})`);
            return loaded.plugin;
        } finally {
            await rm(staging, { recursive: true, force: true });
        }
    }

    async uninstall(pluginId: string, actor: string): Promise<void> {
        const root = this.root();
        const entry = this.registry.get(pluginId);
        if (!entry) throw new BadRequestException(`Unknown plugin "${pluginId}"`);
        if (entry.source !== 'external' || !entry.path) throw new BadRequestException('Only installed plugins can be removed');
        if (isPlatform(entry.plugin)) {
            const options = await this.registry.signInOptions('http://probe');
            if (options.length === 1 && options[0].plugin.manifest.id === pluginId) {
                throw new BadRequestException('This is the only platform people sign in with: connect another one before removing it');
            }
        }
        const folder = resolve(entry.path);
        if (!folder.startsWith(root + sep)) throw new BadRequestException('The plugin does not live in the plugins directory');
        this.registry.unregister(pluginId);
        await rm(folder, { recursive: true, force: true });
        this.events.emit('plugins', pluginId);
        this.logger.log(`Plugin "${pluginId}" removed by ${actor}`);
    }
}
