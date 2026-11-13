import type { AgentProviderPlugin } from './agent-provider';
import type { AgentHarnessPlugin } from './harness';
import type { NotifierPlugin } from './notifier';
import type { PlatformPlugin } from './platform';
import type { KnowledgePlugin } from './knowledge';
import type { ExtensionPlugin } from './extension';
import { parseManifest, type PlatformCapability } from './manifest';

export type AnyPlugin = PlatformPlugin | AgentProviderPlugin | NotifierPlugin | AgentHarnessPlugin | KnowledgePlugin | ExtensionPlugin;

/**
 * Validates the manifest eagerly so a broken plugin fails at load time, with a precise reason. A platform's facets
 * must match what its manifest promises: declaring `code-host` without a `codeHost` facet (or the reverse) is a bug
 * that would otherwise only show up when a job reaches that code path.
 */
export function definePlatform<T extends PlatformPlugin>(plugin: T): T {
    const manifest = parseManifest(plugin.manifest);
    if (manifest.kind !== 'platform') throw new Error(`Plugin "${manifest.id}" must have kind "platform"`);
    const provides = new Set(manifest.provides ?? []);
    if (provides.has('work-source') !== Boolean(plugin.workSource)) {
        throw new Error(`Plugin "${manifest.id}": provides ${provides.has('work-source') ? 'work-source but has no workSource facet' : 'no work-source but has a workSource facet'}`);
    }
    if (provides.has('code-host') !== Boolean(plugin.codeHost)) {
        throw new Error(`Plugin "${manifest.id}": provides ${provides.has('code-host') ? 'code-host but has no codeHost facet' : 'no code-host but has a codeHost facet'}`);
    }
    return plugin;
}

export function defineAgentProvider<T extends AgentProviderPlugin>(plugin: T): T {
    const manifest = parseManifest(plugin.manifest);
    if (manifest.kind !== 'agent-provider') throw new Error(`Plugin "${manifest.id}" must have kind "agent-provider"`);
    return plugin;
}

export function defineNotifier<T extends NotifierPlugin>(plugin: T): T {
    const manifest = parseManifest(plugin.manifest);
    if (manifest.kind !== 'notifier') throw new Error(`Plugin "${manifest.id}" must have kind "notifier"`);
    return plugin;
}

export function isPlatform(plugin: AnyPlugin): plugin is PlatformPlugin {
    return plugin.manifest.kind === 'platform';
}

export function isNotifier(plugin: AnyPlugin): plugin is NotifierPlugin {
    return plugin.manifest.kind === 'notifier';
}

export function isAgentProvider(plugin: AnyPlugin): plugin is AgentProviderPlugin {
    return plugin.manifest.kind === 'agent-provider';
}

export function isHarness(plugin: AnyPlugin): plugin is AgentHarnessPlugin {
    return plugin.manifest.kind === 'harness';
}

export function defineHarness<T extends AgentHarnessPlugin>(plugin: T): T {
    const manifest = parseManifest(plugin.manifest);
    if (manifest.kind !== 'harness') throw new Error(`Plugin "${manifest.id}" must have kind "harness"`);
    return plugin;
}

export function defineKnowledge<T extends KnowledgePlugin>(plugin: T): T {
    const manifest = parseManifest(plugin.manifest);
    if (manifest.kind !== 'knowledge') throw new Error(`Plugin "${manifest.id}" must have kind "knowledge"`);
    if (!plugin.sync && !plugin.search) throw new Error(`Plugin "${manifest.id}" must offer at least one of sync (index mode) or search (live mode)`);
    return plugin;
}

export function defineExtension<T extends ExtensionPlugin>(plugin: T): T {
    const manifest = parseManifest(plugin.manifest);
    if (manifest.kind !== 'extension') throw new Error(`Plugin "${manifest.id}" must have kind "extension"`);
    const granted = new Set(manifest.permissions ?? []);
    const need = (permission: 'tools' | 'ui' | 'events' | 'prompt', has: boolean, what: string) => {
        if (has && !granted.has(permission)) throw new Error(`Plugin "${manifest.id}": ${what} needs the "${permission}" permission in its manifest`);
        if (!has && granted.has(permission)) throw new Error(`Plugin "${manifest.id}": declares "${permission}" but does not implement it`);
    };
    need('tools', Boolean(plugin.tools || plugin.callTool), 'tools');
    if ((plugin.tools && !plugin.callTool) || (!plugin.tools && plugin.callTool)) throw new Error(`Plugin "${manifest.id}": tools and callTool go together`);
    need('ui', Boolean(plugin.panels?.length || plugin.renderPanel), 'panels');
    if ((plugin.panels?.length && !plugin.renderPanel) || (!plugin.panels?.length && plugin.renderPanel)) throw new Error(`Plugin "${manifest.id}": panels and renderPanel go together`);
    need('events', Boolean(plugin.onEvent), 'onEvent');
    need('prompt', Boolean(plugin.promptContext), 'promptContext');
    return plugin;
}

export function isKnowledge(plugin: AnyPlugin): plugin is KnowledgePlugin {
    return plugin.manifest.kind === 'knowledge';
}

export function isExtension(plugin: AnyPlugin): plugin is ExtensionPlugin {
    return plugin.manifest.kind === 'extension';
}

/** Whether a platform provides a capability (by its manifest, the single source of truth). */
export function provides(plugin: AnyPlugin, capability: PlatformCapability): boolean {
    return isPlatform(plugin) && Boolean(plugin.manifest.provides?.includes(capability));
}
