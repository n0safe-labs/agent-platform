import { BadRequestException } from '@nestjs/common';
import { parseManifest, PluginManifestError, type ExtensionPermission, type PluginManifest } from '@agent-platform/plugin-sdk';

/** The largest descriptor accepted: a manifest and a tool preview, nothing else. */
export const MAX_DESCRIPTOR_BYTES = 256 * 1024;
const MAX_TOOLS = 40;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const SHA256 = /^[0-9a-fA-F]{64}$/;

export interface ExtensionToolPreview {
    name: string;
    description: string;
    readOnly: boolean;
}

export interface ExtensionDescriptor {
    manifest: PluginManifest;
    /** Where the self-contained ES module lives (https). */
    module: string;
    /** SHA-256 of that module, so the audited bytes are the installed bytes. */
    sha256: string;
    /** What the extension says it gives agents; shown before installing. */
    tools: ExtensionToolPreview[];
}

export interface ExtensionPreview {
    id: string;
    name: string;
    description: string;
    version: string;
    permissions: ExtensionPermission[];
    network: string[];
    configFields: Array<{ key: string; label: string; secret: boolean }>;
    tools: ExtensionToolPreview[];
    module: string;
    sha256: string;
}

/** Refuses anything but a plain https URL (no credentials embedded in it). */
export function assertSafeUrl(value: string, what: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new BadRequestException(`${what} is not a valid URL`);
    }
    if (url.protocol !== 'https:') throw new BadRequestException(`${what} must use https`);
    if (url.username || url.password) throw new BadRequestException(`${what} must not contain credentials`);
    return url;
}

/**
 * Validates the JSON at a descriptor URL. Pure, so the rules are testable without a network: the fetch caps the size
 * before this runs. Only extensions can be installed this way: a platform or a provider needs more than a manifest.
 */
export function parseExtensionDescriptor(raw: string): ExtensionDescriptor {
    if (Buffer.byteLength(raw, 'utf8') > MAX_DESCRIPTOR_BYTES) throw new BadRequestException('The descriptor is larger than 256 KB');
    let input: unknown;
    try {
        input = JSON.parse(raw);
    } catch {
        throw new BadRequestException('The descriptor is not valid JSON');
    }
    if (!input || typeof input !== 'object') throw new BadRequestException('The descriptor must be a JSON object');
    const value = input as Record<string, unknown>;
    let manifest: PluginManifest;
    try {
        manifest = parseManifest(value.manifest);
    } catch (error) {
        throw new BadRequestException(error instanceof PluginManifestError ? error.message : 'The descriptor has no valid manifest');
    }
    if (manifest.kind !== 'extension') throw new BadRequestException('Only extensions can be installed from a descriptor');
    const moduleUrl = assertSafeUrl(String(value.module ?? ''), 'The module address').href;
    const sha256 = String(value.sha256 ?? '').trim();
    if (!SHA256.test(sha256)) throw new BadRequestException('The descriptor needs the module\'s SHA-256 (64 hexadecimal characters)');

    const rawTools = Array.isArray(value.tools) ? value.tools : [];
    if (rawTools.length > MAX_TOOLS) throw new BadRequestException(`A descriptor can preview at most ${MAX_TOOLS} tools`);
    const tools: ExtensionToolPreview[] = rawTools.map((entry) => {
        const tool = (entry ?? {}) as Record<string, unknown>;
        const name = String(tool.name ?? '');
        if (!TOOL_NAME.test(name)) throw new BadRequestException(`Tool name "${name}" is not lower_snake_case`);
        const description = String(tool.description ?? '').trim();
        if (!description) throw new BadRequestException(`Tool "${name}" needs a description`);
        return { name, description: description.slice(0, 500), readOnly: tool.readOnly === true };
    });
    return { manifest, module: moduleUrl, sha256: sha256.toLowerCase(), tools };
}

export function previewOf(descriptor: ExtensionDescriptor): ExtensionPreview {
    return {
        id: descriptor.manifest.id,
        name: descriptor.manifest.name,
        description: descriptor.manifest.description,
        version: descriptor.manifest.version,
        permissions: descriptor.manifest.permissions ?? [],
        network: descriptor.manifest.network ?? [],
        configFields: descriptor.manifest.config.map((field) => ({ key: field.key, label: field.label, secret: field.type === 'secret' })),
        tools: descriptor.tools,
        module: descriptor.module,
        sha256: descriptor.sha256,
    };
}
