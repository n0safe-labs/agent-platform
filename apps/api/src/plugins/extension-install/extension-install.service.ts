import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { PluginInstallerService } from '@/core/plugins/plugin-installer.service';
import {
    MAX_DESCRIPTOR_BYTES,
    assertSafeUrl,
    parseExtensionDescriptor,
    previewOf,
    type ExtensionDescriptor,
    type ExtensionPreview,
} from './descriptor';

const FETCH_TIMEOUT_MS = 15_000;
const PREVIEW_TTL_MS = 10 * 60 * 1000;

interface PendingPreview {
    descriptor: ExtensionDescriptor;
    expiresAt: number;
}

/**
 * Installs an extension from an https descriptor: fetch, preview permissions and tools, then install only after the
 * administrator confirms. The confirmation is a server-side token, so the descriptor examined is the one installed.
 * The module itself still goes through PluginInstallerService (https, 2 MB, checksum, registered disabled).
 */
@Injectable()
export class ExtensionInstallService {
    private readonly logger = new Logger(ExtensionInstallService.name);
    private readonly pending = new Map<string, PendingPreview>();

    constructor(
        private readonly installer: PluginInstallerService,
        private readonly registry: PluginRegistry,
    ) {}

    private async download(url: URL): Promise<string> {
        let response: Response;
        try {
            response = await this.fetchDescriptor(url);
        } catch {
            throw new BadRequestException('Could not download the descriptor');
        }
        if (new URL(response.url || url.href).protocol !== 'https:') throw new BadRequestException('The descriptor was redirected away from https');
        if (!response.ok) throw new BadRequestException(`The descriptor answered ${response.status}`);
        const declared = Number(response.headers.get('content-length') ?? 0);
        if (declared > MAX_DESCRIPTOR_BYTES) throw new BadRequestException('The descriptor is larger than 256 KB');
        const data = Buffer.from(await response.arrayBuffer());
        if (data.length > MAX_DESCRIPTOR_BYTES) throw new BadRequestException('The descriptor is larger than 256 KB');
        if (!data.length) throw new BadRequestException('The descriptor is empty');
        return data.toString('utf8');
    }

    private fetchDescriptor(url: URL): Promise<Response> {
        return fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
    }

    async preview(urlValue: string): Promise<ExtensionPreview & { token: string }> {
        const url = assertSafeUrl(urlValue, 'The descriptor address');
        const descriptor = parseExtensionDescriptor(await this.download(url));
        if (this.registry.get(descriptor.manifest.id)) throw new BadRequestException(`A plugin with id "${descriptor.manifest.id}" is already installed`);
        // A preview that was never installed expires on its own; nothing secret is held, only the manifest and its URL.
        for (const [token, entry] of this.pending) if (entry.expiresAt < Date.now()) this.pending.delete(token);
        const token = randomBytes(18).toString('base64url');
        this.pending.set(token, { descriptor, expiresAt: Date.now() + PREVIEW_TTL_MS });
        this.logger.log(`Extension "${descriptor.manifest.id}" previewed from ${url.href}`);
        return { ...previewOf(descriptor), token };
    }

    async install(token: string, actor: string): Promise<ExtensionPreview> {
        const entry = this.pending.get(token);
        if (!entry || entry.expiresAt < Date.now()) throw new BadRequestException('The preview expired: fetch the descriptor again');
        this.pending.delete(token);
        const { descriptor } = entry;
        const plugin = await this.installer.install({ url: descriptor.module, sha256: descriptor.sha256 }, actor);
        if (plugin.manifest.id !== descriptor.manifest.id || plugin.manifest.version !== descriptor.manifest.version) {
            // The module and the descriptor disagree: remove what was just written instead of leaving a surprise installed.
            await this.installer.uninstall(plugin.manifest.id, actor).catch(() => undefined);
            throw new BadRequestException('The module does not match the descriptor that was previewed');
        }
        return previewOf(descriptor);
    }
}
