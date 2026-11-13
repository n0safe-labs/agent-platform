import { z } from 'zod';

/** Bumped only on breaking changes to the plugin contracts. Plugins declare the version they were built for. */
export const SDK_VERSION = 2;

export const PLUGIN_KINDS = ['platform', 'agent-provider', 'notifier', 'harness', 'knowledge', 'extension'] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

/**
 * What an extension plugin may do. Each is a separate permission an administrator grants (and can revoke) in the dashboard:
 * `tools` (give agents tools), `ui` (add pages to the dashboard), `events` (hear about jobs and agent activity), `prompt`
 * (add text to what agents are told), `network` (call the hosts the manifest names).
 */
export const EXTENSION_PERMISSIONS = ['tools', 'ui', 'events', 'prompt', 'network'] as const;
export type ExtensionPermission = (typeof EXTENSION_PERMISSIONS)[number];

/**
 * What a platform plugin can be used for. The two are independent: GitHub provides both, Jira only the first,
 * a plain git server only the second. A work scope (a repository, a Jira project) can be bound to a code
 * repository on ANY code host, so "Jira tickets run against code on GitHub" is just two plugins and one binding.
 */
export const PLATFORM_CAPABILITIES = ['work-source', 'code-host'] as const;
export type PlatformCapability = (typeof PLATFORM_CAPABILITIES)[number];

/** Capabilities a model can have; a setting that `needs` one is hidden when the chosen model is known not to have it. */
export const MODEL_CAPABILITIES = ['reasoning', 'tools', 'vision'] as const;
export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

/** What every setting has: its key, how it is labelled, a hint, and the section of the form it belongs to. */
const fieldBase = {
    key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/),
    label: z.string().min(1).max(80),
    help: z.string().max(300).optional(),
    /** A heading the dashboard groups settings under ("Connection", "Limits"...). Settings without one come first. */
    group: z.string().min(1).max(40).optional(),
    /** The setting only applies when the model chosen in the setting `field` has this capability (for example reasoning effort). */
    needs: z.object({ field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/), capability: z.enum(MODEL_CAPABILITIES) }).optional(),
};

/**
 * "The plugin can enumerate valid values at run time": the dashboard asks the plugin (`fieldOptions`) and renders a searchable
 * picker instead of a bare text box. `allowCustom` (default true for text/list, false for select/multiselect) keeps
 * a value that is not listed acceptable: a gateway may expose combos or aliases its list does not show.
 */
export const dynamicOptionsSchema = z.object({
    from: z.literal('dynamic'),
    /** The list is long or server-filtered: the picker sends what the person types as `query`. */
    search: z.boolean().optional(),
    allowCustom: z.boolean().optional(),
});
export type DynamicOptions = z.infer<typeof dynamicOptionsSchema>;


const envName = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

/**
 * A setting an operator can configure for a plugin. The dashboard renders these as a form, so a plugin never
 * needs UI code, and the server checks every value against the same rules before anything is saved. Prefer the typed
 * kinds (`select`, `multiselect`, `toggle`, `number`, `list`); `text`, `url` and `secret` exist for things that cannot be
 * picked (an endpoint, an API key).
 */
export const configFieldSchema = z.discriminatedUnion('type', [
    z.object({
        ...fieldBase,
        type: z.literal('secret'),
        required: z.boolean().optional(),
        /** Render a multi-line box (a PEM key) instead of a single-line password input. */
        multiline: z.boolean().optional(),
        /** Offer a "Generate" button that fills in a random value and shows it once (a shared secret the operator must copy elsewhere). */
        generate: z.boolean().optional(),
        /** Legacy environment variable used when nothing is configured in the dashboard. */
        env: envName.optional(),
    }),
    z.object({
        ...fieldBase,
        type: z.literal('url'),
        required: z.boolean().optional(),
        default: z.string().url().optional(),
        /** Refuse plain http (anything but a local address is then https only). */
        httpsOnly: z.boolean().optional(),
        env: envName.optional(),
    }),
    z.object({
        ...fieldBase,
        type: z.literal('text'),
        required: z.boolean().optional(),
        multiline: z.boolean().optional(),
        default: z.string().max(200).optional(),
        minLength: z.number().int().min(0).max(20000).optional(),
        maxLength: z.number().int().min(1).max(20000).optional(),
        /** A regular expression the whole value must match, and what to tell the operator when it does not. */
        pattern: z.string().max(200).optional(),
        patternHint: z.string().max(120).optional(),
        /** Valid values can be listed at run time (a model id, a project): rendered as a searchable picker. */
        options: dynamicOptionsSchema.optional(),
    }),
    z.object({
        ...fieldBase,
        type: z.literal('select'),
        required: z.boolean().optional(),
        default: z.string().optional(),
        options: z.array(z.object({ value: z.string().min(1).max(80), label: z.string().min(1).max(80), hint: z.string().max(160).optional() })).min(1).max(50),
        /** More valid values can be listed at run time; `options` stays the fallback shown when the list cannot be loaded. */
        dynamicOptions: dynamicOptionsSchema.optional(),
        /** Legacy environment variable used when nothing is configured in the dashboard. */
        env: envName.optional(),
    }),
    z.object({
        ...fieldBase,
        type: z.literal('multiselect'),
        required: z.boolean().optional(),
        default: z.array(z.string()).max(50).optional(),
        options: z.array(z.object({ value: z.string().min(1).max(80), label: z.string().min(1).max(80), hint: z.string().max(160).optional() })).min(1).max(50),
        dynamicOptions: dynamicOptionsSchema.optional(),
        /** At least / at most this many may be chosen. */
        minItems: z.number().int().min(0).max(50).optional(),
        maxItems: z.number().int().min(1).max(50).optional(),
    }),
    z.object({
        ...fieldBase,
        type: z.literal('toggle'),
        default: z.boolean().optional(),
    }),
    z.object({
        ...fieldBase,
        type: z.literal('number'),
        required: z.boolean().optional(),
        default: z.number().optional(),
        min: z.number(),
        max: z.number(),
        /** The size of one step of the stepper; a whole number unless a fraction is given. */
        step: z.number().positive().optional(),
        /** Whole numbers only (the default when step is a whole number). */
        integer: z.boolean().optional(),
        /** What the number counts, shown next to it ("seconds", "tokens"). */
        unit: z.string().max(20).optional(),
    }),
    z.object({
        ...fieldBase,
        type: z.literal('list'),
        required: z.boolean().optional(),
        default: z.array(z.string()).max(100).optional(),
        maxItems: z.number().int().min(1).max(100).optional(),
        /** Each item is checked against this regular expression, with this hint when it does not fit. */
        itemPattern: z.string().max(200).optional(),
        itemHint: z.string().max(120).optional(),
        itemMaxLength: z.number().int().min(1).max(500).optional(),
        /** Values worth offering as suggestions (any other value is still allowed). */
        suggestions: z.array(z.string().min(1).max(120)).max(50).optional(),
        /** Valid entries can be listed at run time: rendered as a multi-select with chips. */
        options: dynamicOptionsSchema.optional(),
    }),
]);
export type ConfigField = z.infer<typeof configFieldSchema>;

export const pluginManifestSchema = z.object({
    /** Stable identifier, e.g. `github`, `9router`. Used in URLs and stored settings. */
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
    kind: z.enum(PLUGIN_KINDS),
    name: z.string().min(1).max(60),
    description: z.string().max(400),
    version: z.string().min(1).max(30),
    sdk: z.literal(SDK_VERSION),
    homepage: z.string().url().optional(),
    /** Platforms only: `work-source` (tickets, comments, assignment, webhooks) and/or `code-host` (clone, push, pull requests). */
    provides: z.array(z.enum(PLATFORM_CAPABILITIES)).max(2).optional(),
    /**
     * Agent providers only: ids this plugin used to be stored under (the host's own provider names, or a rename).
     * Settings written before it existed keep working, and the plugin owns the list instead of the core.
     */
    aliases: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/)).max(10).optional(),
    /** Settings the dashboard renders as a form. */
    config: z.array(configFieldSchema).max(30).default([]),
    /** Knowledge plugins only: the settings of ONE source (a space key, a folder, a query), asked when a source is added. */
    sourceConfig: z.array(configFieldSchema).max(15).optional(),
    /** Extensions only: what the plugin asks to be allowed to do. Nothing works until an administrator grants it. */
    permissions: z.array(z.enum(EXTENSION_PERMISSIONS)).max(5).optional(),
    /** Extensions only: the only hosts its `fetch` may reach (hostnames; subdomains included). Required by the `network` permission. */
    network: z.array(z.string().regex(/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/)).max(20).optional(),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

export class PluginManifestError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'PluginManifestError';
    }
}

/** Validates a manifest (and that field keys are unique). Throws PluginManifestError. */
export function parseManifest(input: unknown): PluginManifest {
    const parsed = pluginManifestSchema.safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new PluginManifestError(`Invalid plugin manifest: ${issue?.path.join('.') || 'manifest'}: ${issue?.message}`);
    }
    const { kind, provides, aliases } = parsed.data;
    if (kind === 'platform' && !provides?.length) throw new PluginManifestError('Invalid plugin manifest: provides: a platform must provide "work-source" and/or "code-host"');
    if (kind !== 'platform' && provides) throw new PluginManifestError(`Invalid plugin manifest: provides: only platforms declare capabilities (this is a ${kind})`);
    if (kind !== 'extension' && (parsed.data.permissions || parsed.data.network)) throw new PluginManifestError(`Invalid plugin manifest: permissions: only extensions declare permissions (this is a ${kind})`);
    if (kind !== 'knowledge' && parsed.data.sourceConfig?.length) throw new PluginManifestError(`Invalid plugin manifest: sourceConfig: only knowledge plugins have sources (this is a ${kind})`);
    if (parsed.data.permissions?.includes('network') && !parsed.data.network?.length) throw new PluginManifestError('Invalid plugin manifest: network: the network permission needs the list of hosts');
    if (parsed.data.network?.length && !parsed.data.permissions?.includes('network')) throw new PluginManifestError('Invalid plugin manifest: network: hosts need the network permission');
    if (aliases && kind !== 'agent-provider') throw new PluginManifestError('Invalid plugin manifest: aliases: only agent providers can declare them');
    if (aliases?.includes(parsed.data.id)) throw new PluginManifestError('Invalid plugin manifest: aliases: a plugin cannot alias its own id');
    if (provides && new Set(provides).size !== provides.length) throw new PluginManifestError('Invalid plugin manifest: provides: duplicate capability');
    const keys = parsed.data.config.map((field) => field.key);
    const duplicate = keys.find((key, index) => keys.indexOf(key) !== index);
    if (duplicate) throw new PluginManifestError(`Invalid plugin manifest: duplicate config key "${duplicate}"`);
    for (const field of parsed.data.config) {
        if (field.needs && !keys.includes(field.needs.field)) throw new PluginManifestError(`Invalid plugin manifest: config "${field.key}" needs unknown setting "${field.needs.field}"`);
    }
    return parsed.data;
}
