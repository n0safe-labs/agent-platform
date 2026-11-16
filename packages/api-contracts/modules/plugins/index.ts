import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Installed plugins and their configuration. Settings come from each plugin's manifest, so this contract
 * is the same for every plugin, present and future.
 * Routes: /plugins/*  (administrators)
 */
const needsSchema = z.object({ field: z.string(), capability: z.enum(['reasoning', 'tools', 'vision']) });
const fieldBase = { key: z.string(), label: z.string(), help: z.string().optional(), group: z.string().optional(), needs: needsSchema.optional() };
/** "The plugin can list valid values at run time": see `plugins.fieldOptions`. */
const dynamicOptionsSchema = z.object({ from: z.literal('dynamic'), search: z.boolean().optional(), allowCustom: z.boolean().optional() });
const optionSchema = z.object({ value: z.string(), label: z.string(), hint: z.string().optional() });

export const configFieldSchema = z.discriminatedUnion('type', [
    z.object({ ...fieldBase, type: z.literal('secret'), required: z.boolean().optional(), multiline: z.boolean().optional(), generate: z.boolean().optional() }),
    z.object({ ...fieldBase, type: z.literal('url'), required: z.boolean().optional(), default: z.string().optional(), httpsOnly: z.boolean().optional() }),
    z.object({
        ...fieldBase,
        type: z.literal('text'),
        required: z.boolean().optional(),
        default: z.string().optional(),
        multiline: z.boolean().optional(),
        minLength: z.number().optional(),
        maxLength: z.number().optional(),
        pattern: z.string().optional(),
        patternHint: z.string().optional(),
        options: dynamicOptionsSchema.optional(),
    }),
    z.object({ ...fieldBase, type: z.literal('select'), required: z.boolean().optional(), default: z.string().optional(), options: z.array(optionSchema), dynamicOptions: dynamicOptionsSchema.optional() }),
    z.object({ ...fieldBase, type: z.literal('multiselect'), required: z.boolean().optional(), default: z.array(z.string()).optional(), options: z.array(optionSchema), dynamicOptions: dynamicOptionsSchema.optional(), minItems: z.number().optional(), maxItems: z.number().optional() }),
    z.object({ ...fieldBase, type: z.literal('toggle'), default: z.boolean().optional() }),
    z.object({ ...fieldBase, type: z.literal('number'), required: z.boolean().optional(), default: z.number().optional(), min: z.number(), max: z.number(), step: z.number().optional(), integer: z.boolean().optional(), unit: z.string().optional() }),
    z.object({
        ...fieldBase,
        type: z.literal('list'),
        required: z.boolean().optional(),
        default: z.array(z.string()).optional(),
        maxItems: z.number().optional(),
        itemPattern: z.string().optional(),
        itemHint: z.string().optional(),
        itemMaxLength: z.number().optional(),
        suggestions: z.array(z.string()).optional(),
        options: dynamicOptionsSchema.optional(),
    }),
]);

/** What one setting can hold: text, a number, on/off, or a list of strings. */
export const configValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

/** What a provider really knows about a model; a missing fact is unknown, not false. */
export const modelFactsSchema = z.object({
    reasoning: z.boolean().optional(),
    reasoningEfforts: z.array(z.string()).optional(),
    contextWindow: z.number().optional(),
    tools: z.boolean().optional(),
    vision: z.boolean().optional(),
    description: z.string().optional(),
});
export const modelInfoSchema = z.object({ id: z.string(), label: z.string(), /** Who serves or owns it, for grouping. */ group: z.string().optional() }).extend(modelFactsSchema.shape);

export const fieldOptionSchema = z.object({ value: z.string(), label: z.string(), hint: z.string().optional(), group: z.string().optional(), facts: modelFactsSchema.optional() });

export const pluginSchema = z.object({
    id: z.string(),
    kind: z.enum(['platform', 'agent-provider', 'notifier', 'harness', 'knowledge', 'extension']),
    /** Platforms: what they can be used for (a source of work, a place code lives). */
    provides: z.array(z.enum(['work-source', 'code-host'])),
    /** Source-of-work platforms: the ways they group work (project, board, epic…), in their own words. */
    dimensions: z.array(z.object({ id: z.string(), label: z.string(), hint: z.string(), example: z.string(), rank: z.number() })),
    /** Agent providers: the ids old settings may still hold (the plugin's own names or a rename). */
    aliases: z.array(z.string()),
    name: z.string(),
    description: z.string(),
    version: z.string(),
    homepage: z.string().nullable(),
    source: z.enum(['builtin', 'external']),
    enabled: z.boolean(),
    /** For platforms: whether this is the primary one (sign-in, first in pickers). */
    active: z.boolean(),
    fields: z.array(configFieldSchema),
    values: z.record(z.string(), configValueSchema.optional()),
    /** Secrets are write-only: only whether each is set, and where it comes from. */
    secrets: z.record(z.string(), z.object({ set: z.boolean(), source: z.enum(['dashboard', 'env']).nullable() })),
});

/** One tool an extension descriptor says it gives agents, shown before installing. */
export const extensionToolSchema = z.object({ name: z.string(), description: z.string(), readOnly: z.boolean() });

/** What a descriptor says before it is installed: the manifest's promises, and the tools it previews. */
export const extensionPreviewSchema = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    version: z.string(),
    permissions: z.array(z.enum(['tools', 'ui', 'events', 'prompt', 'network'])),
    /** Hosts the `network` permission would allow. */
    network: z.array(z.string()),
    configFields: z.array(z.object({ key: z.string(), label: z.string(), secret: z.boolean() })),
    tools: z.array(extensionToolSchema),
    module: z.string(),
    sha256: z.string(),
});

export const pluginsContract = oc.tag('Plugins').prefix('/plugins-admin').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Installed plugins with their settings' })
        .input(z.object({}))
        .output(z.object({
            plugins: z.array(pluginSchema),
            loadErrors: z.array(z.object({ source: z.string(), error: z.string() })),
            /** Whether this server lets administrators install plugins from the dashboard (PLUGINS_INSTALL_ENABLED + PLUGINS_DIR). */
            installEnabled: z.boolean(),
        })),
    configure: oc
        .route({ method: 'POST', path: '/configure', summary: 'Save a plugin\'s settings (omitted secrets stay unchanged)' })
        .input(z.object({ pluginId: z.string(), values: z.record(z.string(), configValueSchema.nullable()) }))
        .output(z.object({ plugin: pluginSchema })),
    validate: oc
        .route({ method: 'POST', path: '/validate', summary: 'Check settings against the plugin\'s rules without saving them (what the form calls as you edit)' })
        .input(z.object({ pluginId: z.string(), values: z.record(z.string(), configValueSchema.nullable()) }))
        .output(z.object({ issues: z.array(z.object({ key: z.string(), message: z.string() })) })),
    setEnabled: oc
        .route({ method: 'POST', path: '/enabled', summary: 'Enable or disable a plugin' })
        .input(z.object({ pluginId: z.string(), enabled: z.boolean() }))
        .output(z.object({ plugin: pluginSchema })),
    clearSecret: oc
        .route({ method: 'POST', path: '/clear-secret', summary: 'Remove a stored secret' })
        .input(z.object({ pluginId: z.string(), key: z.string() }))
        .output(z.object({ plugin: pluginSchema })),
    check: oc
        .route({ method: 'POST', path: '/check', summary: 'Test an agent provider\'s connection (and list its models) or a notifier\'s delivery' })
        .input(z.object({ pluginId: z.string() }))
        .output(z.object({ ready: z.boolean(), detail: z.string().optional(), models: z.array(modelInfoSchema) })),
    install: oc
        .route({ method: 'POST', path: '/install', summary: 'Install a plugin from an https URL, verified against a SHA-256 checksum. It starts disabled.' })
        .input(z.object({ url: z.string().url().max(500), sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, 'Expected 64 hexadecimal characters') }))
        .output(z.object({ plugin: pluginSchema })),
    previewExtension: oc
        .route({ method: 'POST', path: '/extension/preview', summary: 'Fetch an extension descriptor over https and show its permissions and tools; nothing is installed yet' })
        .input(z.object({ url: z.string().url().max(500) }))
        .output(extensionPreviewSchema.extend({ token: z.string() })),
    installExtension: oc
        .route({ method: 'POST', path: '/extension/install', summary: 'Install the extension that was previewed under this token (it starts disabled)' })
        .input(z.object({ token: z.string().min(16).max(200) }))
        .output(z.object({ extension: extensionPreviewSchema })),
    uninstall: oc
        .route({ method: 'POST', path: '/uninstall', summary: 'Remove an installed (external) plugin' })
        .input(z.object({ pluginId: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    models: oc
        .route({ method: 'GET', path: '/models', summary: 'Models of an enabled agent provider (for policies)' })
        .input(z.object({ pluginId: z.string() }))
        .output(z.object({ models: z.array(modelInfoSchema), /** Why the list is empty, when the provider could not answer. */ error: z.string().nullable() })),
    fieldOptions: oc
        .route({ method: 'GET', path: '/field-options', summary: 'Values a setting with dynamic options can take, listed by the plugin (a model, a project…)' })
        .input(z.object({ pluginId: z.string(), key: z.string(), query: z.string().max(200).optional() }))
        .output(z.object({
            options: z.array(fieldOptionSchema),
            /** Why the list could not be loaded (the options may still hold part of it); null when it loaded. */
            error: z.string().nullable(),
        })),
    providers: oc
        .route({ method: 'GET', path: '/providers', summary: 'Enabled agent providers a policy may choose from' })
        .input(z.object({}))
        .output(z.object({ providers: z.array(z.object({ id: z.string(), name: z.string(), ready: z.boolean(), detail: z.string().optional(), /** Ids a stored policy may hold instead of `id`. */ aliases: z.array(z.string()) })) })),
});

export type PluginsContract = typeof pluginsContract;
