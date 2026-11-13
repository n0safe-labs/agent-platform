/**
 * What the Integrations hub says about each integration, derived from data the API already returns.
 * Pure on purpose: the structural types below accept the API's plugin, so none of this needs the UI to be tested.
 */

export type PluginKind = 'platform' | 'agent-provider' | 'notifier' | 'harness' | 'knowledge' | 'extension';
export type Category = 'connections' | 'ai' | 'notifications' | 'knowledge' | 'extensions';

export interface PluginLike {
    id: string;
    kind: PluginKind;
    name: string;
    description?: string;
    enabled: boolean;
    provides: readonly string[];
    fields: ReadonlyArray<{ key: string; label: string; type: string; required?: boolean }>;
    values: Record<string, unknown>;
    secrets: Record<string, { set: boolean } | undefined>;
}
export interface PlatformLike {
    configured: boolean;
    bot?: { handle: string } | null;
    warnings: readonly string[];
}
export interface ReadinessLike {
    ready: boolean;
    detail?: string;
}

export type IntegrationState = 'healthy' | 'setup' | 'disabled' | 'error' | 'attention' | 'unverified';
export interface IntegrationStatus {
    state: IntegrationState;
    tone: 'ok' | 'err' | 'warn' | 'info' | 'plain';
    /** The whole sentence shown on the badge: "Needs setup: API key". */
    label: string;
    /** Labels of the required settings that are still empty. */
    missing: string[];
    detail?: string;
}

export const CATEGORY_OF: Record<PluginKind, Category> = {
    platform: 'connections',
    'agent-provider': 'ai',
    harness: 'ai',
    notifier: 'notifications',
    knowledge: 'knowledge',
    extension: 'extensions',
};

export const categoryOf = (kind: PluginKind): Category => CATEGORY_OF[kind];

export const CATEGORY_LABEL: Record<Category, string> = {
    connections: 'Connections',
    ai: 'AI providers',
    notifications: 'Notifications',
    knowledge: 'Knowledge connectors',
    extensions: 'Extensions',
};

/** One sentence per category: what it is for, in the reader's words. */
export const CATEGORY_PURPOSE: Record<Category, string> = {
    connections: 'Where work arrives and where code lives: GitHub, GitLab, Jira and the like.',
    ai: 'The AI models that do the work, and the instructions they run under.',
    notifications: 'Tell people somewhere else what the bot is doing, such as a chat channel.',
    knowledge: 'Let agents search a wiki, a runbook repository or a ticket archive.',
    extensions: 'Add tools, dashboard pages and listeners. Each permission is granted separately.',
};

const isBlank = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

/** Labels of required settings with no value yet (a secret counts when one is stored or comes from the environment). */
export function missingSettings(plugin: Pick<PluginLike, 'fields' | 'values' | 'secrets'>): string[] {
    const out: string[] = [];
    for (const field of plugin.fields) {
        if (!field.required || field.type === 'toggle') continue;
        const empty = field.type === 'secret' ? !plugin.secrets[field.key]?.set : isBlank(plugin.values[field.key]);
        if (empty) out.push(field.label);
    }
    return out;
}

const HEALTHY_LABEL: Record<PluginKind, string> = {
    platform: 'Connected & healthy',
    'agent-provider': 'Ready',
    harness: 'Active',
    notifier: 'Ready to send',
    knowledge: 'Ready',
    extension: 'Active',
};

const listed = (items: string[]) => (items.length > 3 ? `${items.slice(0, 3).join(', ')} +${items.length - 3}` : items.join(', '));

/**
 * One state for "can I use this right now?", the same for every kind. `check` is the result of a test the operator ran
 * on this visit; it wins over what was known before.
 */
export function statusOf(plugin: PluginLike, extra: { platform?: PlatformLike; readiness?: ReadinessLike; check?: ReadinessLike } = {}): IntegrationStatus {
    const missing = missingSettings(plugin);
    if (!plugin.enabled) return { state: 'disabled', tone: 'plain', label: 'Disabled', missing };
    if (plugin.kind === 'platform') {
        if (missing.length) return { state: 'setup', tone: 'warn', label: `Needs setup: ${listed(missing)}`, missing };
        if (!extra.platform?.configured) return { state: 'setup', tone: 'warn', label: 'Needs setup: connect the bot', missing: ['Bot'] };
        if (extra.platform.warnings.length) return { state: 'attention', tone: 'warn', label: `Needs attention: ${extra.platform.warnings[0]}`, missing, detail: extra.platform.warnings.join(' ') };
        return { state: 'healthy', tone: 'ok', label: HEALTHY_LABEL.platform, missing, detail: extra.platform.bot ? `Acts as ${extra.platform.bot.handle}` : undefined };
    }
    if (missing.length) return { state: 'setup', tone: 'warn', label: `Needs setup: ${listed(missing)}`, missing };
    const verdict = extra.check ?? extra.readiness;
    if (plugin.kind === 'agent-provider' || plugin.kind === 'notifier') {
        if (verdict && !verdict.ready) return { state: 'error', tone: 'err', label: `Error: ${verdict.detail ?? 'not ready'}`, missing, detail: verdict.detail };
        if (verdict?.ready) return { state: 'healthy', tone: 'ok', label: HEALTHY_LABEL[plugin.kind], missing, detail: verdict.detail };
        return { state: 'unverified', tone: 'info', label: 'Configured, not tested yet', missing };
    }
    return { state: 'healthy', tone: 'ok', label: HEALTHY_LABEL[plugin.kind], missing };
}

/** What the integration is for, in one sentence, from its kind and what its manifest says it provides. */
export function whatItGives(plugin: Pick<PluginLike, 'kind' | 'provides'>): string {
    switch (plugin.kind) {
        case 'platform': {
            const source = plugin.provides.includes('work-source');
            const code = plugin.provides.includes('code-host');
            if (source && code) return 'Source of work and where code lives: people ask the bot here, and it opens pull requests here.';
            if (source) return 'Source of work: people ask the bot for work in tickets and issues, and it answers there.';
            if (code) return 'Where code lives: the bot clones repositories, pushes branches and opens pull requests.';
            return 'A place the bot has an account.';
        }
        case 'agent-provider':
            return 'An AI that does the work: reads the task, edits code, answers.';
        case 'harness':
            return 'The instructions the agent runs under: its prompt, rules and how a run ends.';
        case 'notifier':
            return 'Tells people elsewhere what the bot is doing.';
        case 'knowledge':
            return 'Lets agents search a wiki, runbooks or a ticket archive.';
        case 'extension':
            return 'Extra tools, dashboard pages or listeners for agents.';
    }
}

export interface AgentCapability {
    label: string;
    access: 'read' | 'write' | 'run';
}

/** What an agent can do through this integration. Extensions list their permissions on the Extensions tab: here only the general idea. */
export function agentCapabilities(plugin: Pick<PluginLike, 'kind' | 'provides'>): AgentCapability[] {
    switch (plugin.kind) {
        case 'platform': {
            const out: AgentCapability[] = [];
            if (plugin.provides.includes('work-source')) out.push({ label: 'Read tickets', access: 'read' }, { label: 'Comment & update', access: 'write' });
            if (plugin.provides.includes('code-host')) out.push({ label: 'Read code', access: 'read' }, { label: 'Push branches & PRs', access: 'write' });
            return out;
        }
        case 'agent-provider':
            return [{ label: 'Run the agent', access: 'run' }];
        case 'harness':
            return [{ label: 'Shapes agent behaviour', access: 'run' }];
        case 'notifier':
            return [{ label: 'Send messages', access: 'write' }];
        case 'knowledge':
            return [{ label: 'Search sources', access: 'read' }];
        case 'extension':
            return [{ label: 'Tools, pages or events (by permission)', access: 'run' }];
    }
}

export type PrimaryAction = 'connect' | 'fix' | 'configure' | 'enable' | 'test';

/** The one thing to do next on a card. */
export function primaryActionOf(plugin: Pick<PluginLike, 'kind'>, status: IntegrationStatus): PrimaryAction {
    if (status.state === 'disabled') return 'enable';
    if (status.state === 'setup') return plugin.kind === 'platform' ? 'connect' : 'configure';
    if (status.state === 'error' || status.state === 'attention') return 'fix';
    if (status.state === 'unverified') return 'test';
    return 'configure';
}

export const ACTION_LABEL: Record<PrimaryAction, string> = { connect: 'Connect', fix: 'Fix', configure: 'Configure', enable: 'Enable', test: 'Test' };

export interface NextStep {
    kind: 'required' | 'fix' | 'optional' | 'done';
    title: string;
    detail: string;
    category?: Category;
    pluginId?: string;
}

export interface Entry {
    plugin: PluginLike;
    status: IntegrationStatus;
}

/** The single most useful thing to do now: what is missing first, then what is broken, then what is merely nice to have. */
export function nextStep(entries: Entry[]): NextStep {
    const usable = (entry: Entry) => entry.status.state === 'healthy' || entry.status.state === 'unverified';
    const platforms = entries.filter((entry) => entry.plugin.kind === 'platform');
    const providers = entries.filter((entry) => entry.plugin.kind === 'agent-provider');
    const live = (list: Entry[], capability: string) => list.some((entry) => entry.status.state === 'healthy' && entry.plugin.provides.includes(capability));
    const pending = (list: Entry[]) => list.find((entry) => entry.status.state === 'setup' || entry.status.state === 'attention');

    const half = pending(platforms);
    if (!live(platforms, 'work-source')) {
        return half
            ? { kind: 'required', title: `Finish connecting ${half.plugin.name}`, detail: half.status.label, category: 'connections', pluginId: half.plugin.id }
            : { kind: 'required', title: 'Connect a source of work', detail: 'People ask the bot for work in tickets or issues. Turn on GitHub, GitLab or Jira.', category: 'connections' };
    }
    if (!live(platforms, 'code-host')) {
        return { kind: 'required', title: 'Connect where code lives', detail: 'The bot needs a code host to clone repositories and open pull requests.', category: 'connections' };
    }
    if (!providers.some(usable)) {
        const waiting = providers.find((entry) => entry.status.state !== 'disabled' && entry.status.state !== 'healthy') ?? providers.find((entry) => entry.status.state === 'disabled');
        return waiting
            ? { kind: 'required', title: waiting.status.state === 'disabled' ? `Enable ${waiting.plugin.name}` : `Finish setting up ${waiting.plugin.name}`, detail: 'No AI provider is ready: agents cannot run without one.', category: 'ai', pluginId: waiting.plugin.id }
            : { kind: 'required', title: 'Add an AI provider', detail: 'Agents need a model to run. Install a provider plugin.', category: 'ai' };
    }
    const broken = entries.find((entry) => entry.status.state === 'error' || entry.status.state === 'attention' || entry.status.state === 'setup');
    if (broken) return { kind: 'fix', title: `Fix ${broken.plugin.name}`, detail: broken.status.label, category: categoryOf(broken.plugin.kind), pluginId: broken.plugin.id };
    if (!entries.some((entry) => entry.plugin.kind === 'notifier' && entry.plugin.enabled)) {
        return { kind: 'optional', title: 'Optional: get notified elsewhere', detail: 'Send updates to a chat channel so nobody has to watch the issue thread.', category: 'notifications' };
    }
    return { kind: 'done', title: 'Everything you need is connected', detail: 'Nothing is waiting on you here.' };
}

export interface Counts {
    total: number;
    healthy: number;
    needsAction: number;
    disabled: number;
}

export function countStatuses(entries: Entry[]): Counts {
    const counts: Counts = { total: entries.length, healthy: 0, needsAction: 0, disabled: 0 };
    for (const { status } of entries) {
        if (status.state === 'healthy' || status.state === 'unverified') counts.healthy += 1;
        else if (status.state === 'disabled') counts.disabled += 1;
        else counts.needsAction += 1;
    }
    return counts;
}

export type StatusFilter = 'all' | 'healthy' | 'action' | 'disabled';

/** Search by name, id or description and filter by status, for hubs with many integrations. */
export function filterEntries<T extends Entry>(entries: T[], query: string, filter: StatusFilter): T[] {
    const needle = query.trim().toLowerCase();
    return entries.filter(({ plugin, status }) => {
        const ok = status.state === 'healthy' || status.state === 'unverified';
        if (filter === 'healthy' && !ok) return false;
        if (filter === 'disabled' && status.state !== 'disabled') return false;
        if (filter === 'action' && (ok || status.state === 'disabled')) return false;
        if (!needle) return true;
        return [plugin.name, plugin.id, plugin.description ?? ''].some((text) => text.toLowerCase().includes(needle));
    });
}

/** Search and filter only help once the list is long enough to need them. */
export const FILTER_THRESHOLD = 6;
