import {
    dynamicOptionsOf,
    isAgentProvider,
    type AnyPlugin,
    type ConfigField,
    type FieldOption,
    type FieldOptionsCapable,
    type FieldOptionsResult,
    type ModelInfo,
    type PluginContext,
} from '@agent-platform/plugin-sdk';

/** Above the slowest built-in model listing (8s), so a working provider is never reported as timed out. */
export const FIELD_OPTIONS_TIMEOUT_MS = 8_000;
export const FIELD_OPTIONS_TTL_MS = 20_000;
const MAX_OPTIONS = 500;

export interface FieldOptionsAnswer {
    options: FieldOption[];
    /** Why the list could not be loaded; null when it loaded. */
    error: string | null;
}

/** A model as a picker option: the id is the value, what the provider knows about it rides along as facts. */
export function modelOption(model: ModelInfo): FieldOption {
    const { id, label, description, group, ...rest } = model;
    const facts = Object.fromEntries(Object.entries({ ...rest, ...(description ? { description } : {}) }).filter(([, value]) => value !== undefined));
    return {
        value: id,
        label: label || id,
        ...(label && label !== id ? { hint: id } : {}),
        ...(group ? { group } : {}),
        ...(Object.keys(facts).length ? { facts } : {}),
    };
}

const matches = (option: FieldOption, query: string) => {
    const needle = query.trim().toLowerCase();
    return !needle || [option.value, option.label, option.hint ?? '', option.group ?? ''].some((text) => text.toLowerCase().includes(needle));
};

/** The setting a key names, in the plugin's settings or (knowledge plugins) its per-source settings. */
export function findField(plugin: AnyPlugin, key: string): ConfigField | undefined {
    return plugin.manifest.config.find((field) => field.key === key) ?? plugin.manifest.sourceConfig?.find((field) => field.key === key);
}

/**
 * Ask a plugin for the values of one setting. Never throws and never waits longer than `timeoutMs`: a provider that is down
 * becomes an `error` text the form shows next to a "type a value" fallback. Without its own `fieldOptions`, an agent
 * provider answers from `models`.
 */
export async function resolveFieldOptions(
    plugin: AnyPlugin,
    ctx: PluginContext,
    key: string,
    query: string | undefined,
    timeoutMs = FIELD_OPTIONS_TIMEOUT_MS,
): Promise<FieldOptionsAnswer> {
    const field = findField(plugin, key);
    if (!field) return { options: [], error: `Unknown setting "${key}"` };
    if (!dynamicOptionsOf(field)) return { options: [], error: `"${field.label}" has no list of values to choose from` };

    const own = (plugin as FieldOptionsCapable).fieldOptions;
    let work: Promise<FieldOptionsResult>;
    if (own) work = Promise.resolve().then(() => own.call(plugin, ctx, key, query));
    else if (isAgentProvider(plugin)) work = Promise.resolve().then(async () => ({ options: (await plugin.models(ctx)).map(modelOption) }));
    else return { options: [], error: `${plugin.manifest.name} does not list values for "${field.label}"` };

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const result = await Promise.race([
            work,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`${plugin.manifest.name} did not answer within ${Math.round(timeoutMs / 1000)}s. It may be starting, busy, or unreachable.`)), timeoutMs);
            }),
        ]);
        const seen = new Set<string>();
        const options = (result.options ?? [])
            .filter((option) => option && typeof option.value === 'string' && option.value && !seen.has(option.value) && seen.add(option.value))
            .filter((option) => matches(option, query ?? ''))
            .slice(0, MAX_OPTIONS);
        return { options, error: result.error ?? null };
    } catch (error) {
        // `work` may still reject after the race is lost: keep that from becoming an unhandled rejection.
        work.catch(() => undefined);
        return { options: [], error: (error instanceof Error ? error.message : 'Could not list the values').slice(0, 300) };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** A short cache so typing in a picker, or opening two forms, does not hit the provider each time. */
export class FieldOptionsCache {
    private readonly entries = new Map<string, { at: number; answer: FieldOptionsAnswer }>();

    constructor(private readonly ttlMs = FIELD_OPTIONS_TTL_MS, private readonly now: () => number = Date.now) {}

    async get(pluginId: string, key: string, query: string | undefined, load: () => Promise<FieldOptionsAnswer>): Promise<FieldOptionsAnswer> {
        const id = `${pluginId}\u0000${key}\u0000${(query ?? '').trim().toLowerCase()}`;
        const hit = this.entries.get(id);
        if (hit && this.now() - hit.at < this.ttlMs) return hit.answer;
        const answer = await load();
        // A failure is not worth remembering: the Retry button must really retry.
        if (!answer.error) this.entries.set(id, { at: this.now(), answer });
        return answer;
    }

    /** Settings changed (or the plugin was disabled): what it listed may be different now. */
    forget(pluginId: string): void {
        for (const id of this.entries.keys()) if (id.startsWith(`${pluginId}\u0000`)) this.entries.delete(id);
    }
}
