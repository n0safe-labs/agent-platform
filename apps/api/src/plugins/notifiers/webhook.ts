import { createHmac } from 'crypto';
import {
    SDK_VERSION,
    defineNotifier,
    parseManifest,
    type FieldOption,
    type FieldOptionsCapable,
    type NotifierCheck,
    type NotifierPlugin,
    type PlatformNotice,
    type PluginContext,
} from '@agent-platform/plugin-sdk';

const SEND_TIMEOUT_MS = 4_000;
const FORMATS = ['json', 'slack', 'discord'] as const;
type Format = (typeof FORMATS)[number];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const TYPES: ReadonlyArray<{ value: PlatformNotice['type']; label: string; hint: string }> = [
    { value: 'job.queued', label: 'Queued', hint: 'A job was accepted and is waiting for a worker.' },
    { value: 'job.running', label: 'Started', hint: 'A worker picked the job up.' },
    { value: 'job.succeeded', label: 'Succeeded', hint: 'The job finished (a pull request may have been opened).' },
    { value: 'job.failed', label: 'Failed', hint: 'The job failed or timed out.' },
    { value: 'job.cancelled', label: 'Cancelled', hint: 'Someone cancelled the job.' },
    { value: 'job.refused', label: 'Refused', hint: 'A request was turned down by a policy before anything started.' },
];
const DEFAULT_TYPES: PlatformNotice['type'][] = ['job.succeeded', 'job.failed', 'job.refused'];
const ROLES = [
    { value: 'issue_solver', label: 'Solving issues' },
    { value: 'code_reviewer', label: 'Reviewing pull requests' },
    { value: 'issue_triage', label: 'Triaging issues' },
];

const manifest = parseManifest({
    id: 'webhook',
    kind: 'notifier',
    name: 'Webhook',
    description: 'Post job events to a URL: signed JSON for your own tooling, or ready-made messages for Slack and Discord. Choose which events, roles and projects it reports.',
    version: '1.1.0',
    sdk: SDK_VERSION,
    config: [
        {
            type: 'secret',
            group: 'Connection',
            key: 'url',
            label: 'Webhook URL',
            help: 'Where events are posted. Slack and Discord webhook URLs contain a secret, so it is stored encrypted and never shown again.',
            required: true,
            env: 'NOTIFY_WEBHOOK_URL',
        },
        {
            type: 'select',
            group: 'Connection',
            key: 'format',
            label: 'Format',
            default: 'json',
            options: [
                { value: 'json', label: 'JSON (for your own tools)' },
                { value: 'slack', label: 'Slack message' },
                { value: 'discord', label: 'Discord message' },
            ],
        },
        {
            type: 'secret',
            group: 'Connection',
            key: 'signingSecret',
            label: 'Signing secret',
            help: 'JSON format only. Each request carries an x-agent-platform-signature header: sha256= and the HMAC of the body.',
        },
        {
            type: 'toggle',
            group: 'Connection',
            key: 'requireHttps',
            label: 'Require https',
            help: 'Refuse a plain http address (a local one is still allowed), so the events and the signature are never sent in the clear.',
            default: true,
        },
        {
            type: 'multiselect',
            group: 'What to send',
            key: 'types',
            label: 'Events',
            help: 'Which things that happen are reported.',
            required: true,
            minItems: 1,
            default: [...DEFAULT_TYPES],
            options: TYPES.map((entry) => ({ value: entry.value, label: entry.label, hint: entry.hint })),
        },
        {
            type: 'multiselect',
            group: 'What to send',
            key: 'roles',
            label: 'Kinds of work',
            help: 'Only report work of these kinds.',
            required: true,
            minItems: 1,
            default: ROLES.map((role) => role.value),
            options: ROLES,
        },
        {
            type: 'list',
            group: 'What to send',
            key: 'repositories',
            label: 'Only these projects',
            help: 'Names or patterns, for example acme/*. Empty = every project. Pick from the projects the platforms can see, or type a pattern.',
            // The projects and repositories the enabled platforms list; a pattern such as acme/* is not in that list, so it stays allowed.
            options: { from: 'dynamic', search: true, allowCustom: true },
            maxItems: 30,
            itemMaxLength: 120,
            itemPattern: '[A-Za-z0-9_.*/#-]+',
            itemHint: 'Letters, digits and . _ - / # * only',
        },
        {
            type: 'text',
            group: 'Message',
            key: 'titlePrefix',
            label: 'Prefix',
            help: 'Put in front of every message, for example [agent-platform].',
            maxLength: 40,
        },
        {
            type: 'toggle',
            group: 'Message',
            key: 'includeSummary',
            label: 'Include the outcome text',
            help: 'The agent’s summary (JSON format) and the failure reason. Turn off to send only the headline and links.',
            default: true,
        },
        {
            type: 'number',
            group: 'Delivery',
            key: 'timeoutSeconds',
            label: 'Time allowed per delivery',
            help: 'A delivery that takes longer is dropped. The platform cuts every notifier off after 5 seconds.',
            default: 4,
            min: 1,
            max: 4,
            unit: 'seconds',
        },
    ],
});

export interface WebhookSettings {
    types: ReadonlyArray<string>;
    roles: ReadonlyArray<string>;
    repositories: ReadonlyArray<string>;
    prefix: string;
    includeSummary: boolean;
}

const list = (value: unknown): string[] | null => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : null);

/** What the operator chose, with the defaults of a notifier that was never configured. */
export function settingsOf(config: Readonly<Record<string, unknown>>): WebhookSettings {
    // Before events were a list the setting was one of three presets: honour it until the list is chosen.
    const legacy = config.events === 'all' ? TYPES.map((entry) => entry.value) : config.events === 'failures' ? ['job.failed'] : null;
    return {
        types: list(config.types) ?? legacy ?? DEFAULT_TYPES,
        roles: list(config.roles) ?? ROLES.map((role) => role.value),
        repositories: list(config.repositories) ?? [],
        prefix: typeof config.titlePrefix === 'string' ? config.titlePrefix.trim() : '',
        includeSummary: config.includeSummary !== false,
    };
}

const escapeRegExp = (value: string) => value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const globToRegExp = (pattern: string) => new RegExp(`^${escapeRegExp(pattern).replace(/\*/g, '.*')}$`, 'i');

/** Whether the settings let this notice through: its event, its kind of work and its project must all fit. */
export function shouldSend(settings: Pick<WebhookSettings, 'types' | 'roles' | 'repositories'>, notice: Pick<PlatformNotice, 'type' | 'role' | 'repository'>): boolean {
    if (!settings.types.includes(notice.type)) return false;
    // A notice that names no kind of work (a refusal) is not held back by the kind filter.
    if (notice.role && settings.roles.length && !settings.roles.includes(notice.role)) return false;
    if (settings.repositories.length && !settings.repositories.some((pattern) => globToRegExp(pattern).test(notice.repository))) return false;
    return true;
}

const ICON: Record<PlatformNotice['type'], string> = {
    'job.queued': '👀',
    'job.running': '⚙️',
    'job.succeeded': '✅',
    'job.failed': '❌',
    'job.cancelled': '⏹',
    'job.refused': '🚫',
};

function text(notice: PlatformNotice, options: { prefix?: string; includeSummary?: boolean } = {}): string {
    const lines = [`${ICON[notice.type]} ${options.prefix ? `${options.prefix} ` : ''}${notice.title}`];
    if (options.includeSummary !== false) {
        if (notice.reason) lines.push(notice.reason);
        if (notice.failure) lines.push(notice.failure.slice(0, 500));
    }
    if (notice.pullRequestUrl) lines.push(notice.pullRequestUrl);
    else if (notice.url) lines.push(notice.url);
    return lines.join('\n');
}

/** The request body for a format. Exported for tests. */
export function bodyFor(format: Format, notice: PlatformNotice, options: { prefix?: string; includeSummary?: boolean } = {}): Record<string, unknown> {
    if (format === 'slack') return { text: text(notice, options) };
    if (format === 'discord') return { content: text(notice, options).slice(0, 1900) };
    const { summary, failure, reason, ...rest } = notice;
    return {
        event: notice.type,
        ...rest,
        ...(options.includeSummary === false ? {} : { summary, failure, reason }),
        ...(options.prefix ? { title: `${options.prefix} ${notice.title}` } : {}),
    };
}

export function signBody(secret: string, body: string): string {
    return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function endpointOf(ctx: PluginContext): URL | null {
    const raw = ctx.secret('url');
    if (!raw) return null;
    try {
        const url = new URL(raw);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        // Plain http carries the events (and the signature) in the clear: refused unless it stays on this machine.
        if (ctx.config.requireHttps !== false && url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) return null;
        return url;
    } catch {
        return null;
    }
}

const formatOf = (ctx: PluginContext): Format => (FORMATS as readonly string[]).includes(String(ctx.config.format)) ? (ctx.config.format as Format) : 'json';

/** The time allowed for one delivery: the operator's, never more than the platform's own cut-off. */
const timeoutOf = (ctx: PluginContext): number => (typeof ctx.config.timeoutSeconds === 'number' ? Math.min(SEND_TIMEOUT_MS, Math.max(1000, ctx.config.timeoutSeconds * 1000)) : SEND_TIMEOUT_MS);

async function send(ctx: PluginContext, notice: PlatformNotice): Promise<void> {
    const url = endpointOf(ctx);
    if (!url) throw new Error('no valid webhook URL is configured');
    const format = formatOf(ctx);
    const settings = settingsOf(ctx.config);
    const body = JSON.stringify(bodyFor(format, notice, { prefix: settings.prefix, includeSummary: settings.includeSummary }));
    const secret = ctx.secret('signingSecret');
    const response = await ctx.fetch(url, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-agent-platform-event': notice.type,
            ...(secret && format === 'json' ? { 'x-agent-platform-signature': signBody(secret, body) } : {}),
        },
        body,
        redirect: 'error', // a redirect could bounce the (signed) payload to somewhere the operator never chose
        signal: AbortSignal.timeout(timeoutOf(ctx)),
    });
    if (!response.ok) throw new Error(`the endpoint answered ${response.status}`);
}

/**
 * Where the list of projects a notifier can be limited to comes from. The notifier cannot reach the platforms itself:
 * the module that registers it plugs this in (see `NotifiersPluginModule`). Until then the list is empty.
 */
export const projectSource: { list: () => Promise<FieldOption[]> } = { list: async () => [] };

export const webhookNotifier: NotifierPlugin & FieldOptionsCapable = defineNotifier({
    manifest,

    async fieldOptions(_ctx, key) {
        if (key !== 'repositories') return { options: [], error: `“${key}” has no list of values` };
        return { options: await projectSource.list() };
    },

    async check(ctx): Promise<NotifierCheck> {
        if (!endpointOf(ctx)) return { ready: false, detail: ctx.config.requireHttps !== false ? 'Set a valid https webhook URL (plain http is refused unless it is a local address)' : 'Set a valid http(s) webhook URL' };
        try {
            await send(ctx, {
                type: 'job.succeeded',
                at: new Date().toISOString(),
                title: 'Test message: this notifier works',
                repository: 'acme/example',
                number: 1,
            });
            return { ready: true, detail: 'A test message was delivered' };
        } catch (error) {
            return { ready: false, detail: `Could not deliver: ${error instanceof Error ? error.message : 'unknown error'}` };
        }
    },

    async notify(ctx, notice) {
        if (!endpointOf(ctx) || !shouldSend(settingsOf(ctx.config), notice)) return;
        await send(ctx, notice);
    },
});
