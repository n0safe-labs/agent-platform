import { Injectable } from '@nestjs/common';
import { isKnowledge, type KnowledgePlugin, type KnowledgeSourceSettings, type PluginContext } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';

export type KnowledgeMode = 'index' | 'live';

/** The modes a knowledge plugin offers, by which methods it implements. */
export function modesOf(plugin: Pick<KnowledgePlugin, 'sync' | 'search'>): KnowledgeMode[] {
    const modes: KnowledgeMode[] = [];
    if (typeof plugin.sync === 'function') modes.push('index');
    if (typeof plugin.search === 'function') modes.push('live');
    return modes;
}

/** Runs `work`, giving up (and ignoring its result) after `ms`. */
export async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)), ms);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** Knowledge plugins as the rest of the module sees them: found by id, with the context they run in. */
@Injectable()
export class KnowledgePluginsService {
    constructor(private readonly registry: PluginRegistry) {}

    /** An installed knowledge plugin (enabled or not), or null. */
    find(id: string): KnowledgePlugin | null {
        const entry = this.registry.get(id);
        return entry && isKnowledge(entry.plugin) ? entry.plugin : null;
    }

    all(): KnowledgePlugin[] {
        return this.registry.list('knowledge').flatMap((entry) => (isKnowledge(entry.plugin) ? [entry.plugin] : []));
    }

    isEnabled(id: string): Promise<boolean> {
        return this.registry.isEnabled(id);
    }

    /** The plugin and its context; throws when it is missing or disabled. */
    async use(id: string): Promise<{ plugin: KnowledgePlugin; ctx: PluginContext }> {
        const plugin = this.find(id);
        if (!plugin) throw new Error(`The knowledge plugin "${id}" is not installed`);
        if (!(await this.registry.isEnabled(id))) throw new Error(`The knowledge plugin "${id}" is disabled: enable it on the Plugins page`);
        return { plugin, ctx: await this.registry.context(id) };
    }

    /** Like `use`, and also asks the plugin whether it can reach its system with these settings. */
    async useReady(id: string, settings: KnowledgeSourceSettings): Promise<{ plugin: KnowledgePlugin; ctx: PluginContext }> {
        const used = await this.use(id);
        const check = await withTimeout(used.plugin.check(used.ctx, settings), 20_000, 'The plugin check');
        if (!check.ready) throw new Error(check.detail ? `The plugin is not ready: ${check.detail}` : 'The plugin is not ready');
        return used;
    }

    /** Whether a plugin is set up (for the overview); never throws. */
    async ready(id: string): Promise<boolean> {
        try {
            const { plugin, ctx } = await this.use(id);
            return (await withTimeout(plugin.check(ctx), 5_000, 'The plugin check')).ready;
        } catch {
            return false;
        }
    }
}
