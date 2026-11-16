import { validateConfig, type ConfigField } from '@agent-platform/plugin-sdk';

/**
 * The settings REGISTRY: every platform-wide behaviour that can be tuned, described once (pure data and pure functions).
 * The store (`SettingsService`) resolves a value project -> global -> env -> default; the dashboard renders each definition
 * as the right control. Secrets are never settings: they live in the plugin secret store.
 */

export type SettingValue = string | number | boolean | string[];
export type SettingType = 'select' | 'multiselect' | 'toggle' | 'number' | 'list' | 'text' | 'url';
export type SettingScope = 'global' | 'project';
export type SettingSource = 'project' | 'global' | 'env' | 'default';

export const SETTING_GROUPS = ['Web access', 'Agents', 'CI', 'Assistant', 'Approvals', 'Orchestrator', 'Limits', 'Budgets', 'Notifications'] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

export interface SettingOption {
    value: string;
    label: string;
    hint?: string;
}

/** Options that exist only at read time: the dashboard shows a select of what is really there. */
export type OptionsFrom =
    | { from: 'providers' }
    | { from: 'models'; providerSetting: string }
    | { from: 'mcpServers' }
    | { from: 'projects' };

export type SettingOptions = SettingOption[] | OptionsFrom;

export interface SettingRequirement {
    /** The setting that must be on (toggle), set (anything else), or one of `in`. */
    key: string;
    in?: Array<string | boolean>;
    /** Shown as a hint: "Needs web access to be on". */
    hint: string;
}

export interface SettingDefinition {
    key: string;
    group: SettingGroup;
    label: string;
    help: string;
    type: SettingType;
    default: SettingValue;
    /** The environment variable that provides the default for this deployment. */
    env?: string;
    /** `global` is always allowed; `project` where a project may override it. */
    scopes: SettingScope[];
    requires?: SettingRequirement;
    options?: SettingOptions;
    /** `orchestrator-mode`: stored in its own table, the registry delegates to it instead of duplicating. */
    storage?: 'orchestrator-mode';
    // number
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
    // list
    itemPattern?: string;
    itemHint?: string;
    maxItems?: number;
    suggestions?: string[];
    // text / url
    maxLength?: number;
    /** A select may be left empty ("pick automatically"). */
    allowEmpty?: boolean;
}

const opt = (value: string, label: string, hint?: string): SettingOption => ({ value, label, ...(hint ? { hint } : {}) });

export const SETTINGS: readonly SettingDefinition[] = [
    {
        key: 'web.mode',
        group: 'Web access',
        label: 'Web access for agents',
        help: 'What the built-in agent may read on the web. Environments registered for testing are always reachable.',
        type: 'select',
        default: 'off',
        env: 'AGENT_WEB_MODE',
        scopes: ['global', 'project'],
        options: [
            opt('off', 'Off', 'No web access'),
            opt('allowlist', 'Allowlist', 'Only the hosts listed below (and their subdomains)'),
            opt('public', 'Public web', 'Any public address; private and cloud-metadata addresses stay blocked'),
        ],
    },
    {
        key: 'web.hosts',
        group: 'Web access',
        label: 'Allowed hosts',
        help: 'Hostnames the agent may read when web access is an allowlist (docs sites, package registries). Subdomains are included.',
        type: 'list',
        default: [],
        env: 'AGENT_WEB_HOSTS',
        scopes: ['global', 'project'],
        requires: { key: 'web.mode', in: ['allowlist'], hint: 'Needs web access to be an allowlist' },
        itemPattern: '[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?',
        itemHint: 'A hostname such as docs.example.com',
        maxItems: 100,
    },
    {
        key: 'web.searchUrl',
        group: 'Web access',
        label: 'Search endpoint',
        help: 'A SearXNG-compatible search endpoint (its JSON API). It turns on the agent’s web search tool; empty means no search.',
        type: 'url',
        default: '',
        env: 'AGENT_SEARCH_URL',
        scopes: ['global'],
        requires: { key: 'web.mode', in: ['allowlist', 'public'], hint: 'Needs web access to be on' },
        allowEmpty: true,
    },
    {
        key: 'worker.imageCanary',
        group: 'Agents',
        label: 'Canary worker image',
        help: 'A tag and the share of jobs that use it, as tag@percent (for example canary@20). The job id decides which jobs get it, so a retry keeps its image. If the tag is not built on this machine the job falls back to the normal image and the fallback is recorded on the job. Empty = every job uses the normal worker image.',
        type: 'text',
        default: '',
        scopes: ['global', 'project'],
        maxLength: 140,
    },
    {
        key: 'agents.explore',
        group: 'Agents',
        label: 'Explorer sub-agent',
        help: 'Lets the built-in agent hand searches to a read-only explorer, which keeps its own context short.',
        type: 'toggle',
        default: true,
        env: 'AGENT_EXPLORE',
        scopes: ['global', 'project'],
    },
    {
        key: 'agents.selfCritique',
        group: 'Agents',
        label: 'Self-critique pass',
        help: 'After the first answer, a critic compares the diff with the task; serious findings get one corrective pass. Auto allows the agent to decide, always runs it.',
        type: 'select',
        default: 'off',
        env: 'AGENT_SELF_CRITIQUE',
        scopes: ['global', 'project'],
        options: [opt('off', 'Off', 'No critique pass'), opt('auto', 'Auto', 'Only when the agent thinks it is worth it'), opt('always', 'Always', 'Critique every completed answer')],
    },
    {
        key: 'agents.dryRun',
        group: 'Agents',
        label: 'Dry-run write tools',
        help: 'Preview the files and commands a write or shell call would touch. Confirm holds the first call until it is repeated with confirmation.',
        type: 'select',
        default: 'off',
        env: 'AGENT_DRY_RUN',
        scopes: ['global', 'project'],
        options: [opt('off', 'Off', 'Apply write tools immediately'), opt('preview', 'Preview', 'Show a preview, still apply'), opt('confirm', 'Confirm', 'Hold the first call until confirmed')],
    },
    {
        key: 'agents.ciFollowUp',
        group: 'Agents',
        label: 'Follow up on failing checks',
        help: 'When checks fail on a pull request an agent opened, start a follow-up run that fixes it on the same branch.',
        type: 'toggle',
        default: false,
        env: undefined,
        scopes: ['global', 'project'],
    },
    {
        key: 'agents.ciFollowUpRounds',
        group: 'Agents',
        label: 'Follow-up rounds',
        help: 'How many follow-up runs one pull request may get before the agent stops and says what still fails.',
        type: 'number',
        default: 2,
        env: undefined,
        scopes: ['global', 'project'],
        requires: { key: 'agents.ciFollowUp', hint: 'Needs follow-up on failing checks to be on' },
        min: 1,
        max: 5,
        step: 1,
        unit: 'rounds',
    },
    {
        key: 'ci.investigateFailures',
        group: 'CI',
        label: 'Investigate failing default-branch runs',
        help: 'When a workflow or check suite fails on the default branch, start an investigator job that explains the failure and says what to change. It never modifies the repository.',
        type: 'toggle',
        default: false,
        scopes: ['global', 'project'],
    },
    {
        key: 'ci.maxInvestigationsPerDay',
        group: 'CI',
        label: 'Investigations per repository per day',
        help: 'How many automatic investigations one repository may start in a rolling day. Further failures are skipped and the webhook ledger records why.',
        type: 'number',
        default: 3,
        scopes: ['global', 'project'],
        requires: { key: 'ci.investigateFailures', hint: 'Needs automatic investigation to be on' },
        min: 1,
        max: 20,
        step: 1,
        unit: 'investigations',
    },
    {
        key: 'github.autoTriage',
        group: 'Agents',
        label: 'Triage newly opened issues',
        help: 'When an issue is opened or edited, start one read-only issue_triage job for it. Off by default; bot-authored issues are never triaged.',
        type: 'toggle',
        default: false,
        scopes: ['global', 'project'],
    },
    {
        key: 'github.autoTriageLabels',
        group: 'Agents',
        label: 'Auto-triage label filters',
        help: 'Only triage issues that carry at least one of these labels. Empty means every issue qualifies.',
        type: 'list',
        default: [],
        scopes: ['global', 'project'],
        requires: { key: 'github.autoTriage', hint: 'Needs automatic triage to be on' },
        itemPattern: '[A-Za-z0-9][A-Za-z0-9 ._/:-]{0,99}',
        itemHint: 'A label such as bug',
        maxItems: 20,
    },
    {
        key: 'github.autoTriageMaxPerDay',
        group: 'Agents',
        label: 'Automatic triages per repository per day',
        help: 'How many automatic triages one repository may start in a rolling day. Further issues are skipped and the webhook ledger records why.',
        type: 'number',
        default: 10,
        scopes: ['global', 'project'],
        requires: { key: 'github.autoTriage', hint: 'Needs automatic triage to be on' },
        min: 1,
        max: 50,
        step: 1,
        unit: 'triages',
    },
    {
        key: 'github.autoAssignLabel',
        group: 'Agents',
        label: 'Hand labeled issues to the agent',
        help: 'When an issue gets this label, assign the bot and start one issue_solver job for that revision. Empty turns it off.',
        type: 'text',
        default: '',
        scopes: ['global', 'project'],
        maxLength: 100,
    },
    {
        key: 'github.autoAssignMaxPerDay',
        group: 'Agents',
        label: 'Automatic assignments per repository per day',
        help: 'How many label-triggered solve jobs one repository may start in a rolling day. Further labels are skipped and the webhook ledger records why.',
        type: 'number',
        default: 5,
        scopes: ['global', 'project'],
        requires: { key: 'github.autoAssignLabel', hint: 'Needs a hand-off label to be set' },
        min: 1,
        max: 20,
        step: 1,
        unit: 'jobs',
    },
    {
        key: 'github.reviewSlaHours',
        group: 'Agents',
        label: 'Review SLA (hours)',
        help: 'A pull request whose newest review job is older than this is shown as overdue. It never starts work by itself.',
        type: 'number',
        default: 24,
        scopes: ['global', 'project'],
        min: 1,
        max: 720,
        step: 1,
        unit: 'hours',
    },
    {
        key: 'github.mergeQueue',
        group: 'CI',
        label: 'Merge queue',
        help: 'Pull request numbers waiting to merge, head first. Managed from the repository panel; the queue merges only a head pull request whose checks are green.',
        type: 'list',
        default: [],
        scopes: ['global', 'project'],
        itemPattern: '[1-9][0-9]{0,8}',
        itemHint: 'A pull request number such as 42',
        maxItems: 20,
    },
    {
        key: 'github.mergeQueueRepositories',
        group: 'CI',
        label: 'Repositories with a merge queue',
        help: 'Written when a repository queue becomes non-empty; it is how the background merge worker finds the queues.',
        type: 'list',
        default: [],
        scopes: ['global'],
        itemPattern: '[a-z0-9][a-z0-9-]{0,40}:[^\\s]{1,200}',
        itemHint: 'A platform and repository such as github:acme/app',
        maxItems: 200,
    },
    {
        key: 'agents.maxSteps',
        group: 'Agents',
        label: 'Default step budget',
        help: 'How many steps an agent may take when its repository policy does not say. Agents can ask for more.',
        type: 'number',
        default: 200,
        scopes: ['global'],
        min: 5,
        max: 500,
        step: 5,
        unit: 'steps',
    },
    {
        key: 'agents.autoApprove',
        group: 'Approvals',
        label: 'Approved without a person',
        help: 'Kinds of request that are granted automatically, within safe limits. Everything else waits for a person.',
        type: 'multiselect',
        default: ['budget'],
        env: 'AGENT_AUTO_APPROVE',
        scopes: ['global', 'project'],
        options: [
            opt('budget', 'More steps or minutes', 'A larger budget, within the safe limits'),
            opt('web_host', 'Reading a web host', 'A host an agent asks to read'),
            opt('resources', 'A bigger worker', 'More memory or CPUs, within the safe limits'),
        ],
    },
    {
        key: 'agents.requestableSecrets',
        group: 'Approvals',
        label: 'Credentials an agent may ask for',
        help: 'Names (not values) of credentials an agent may request. Each is read from the controller’s environment and an administrator approves every request.',
        type: 'list',
        default: [],
        env: 'AGENT_REQUESTABLE_SECRETS',
        scopes: ['global'],
        itemPattern: '[A-Za-z_][A-Za-z0-9_]*',
        itemHint: 'An environment variable name such as NPM_TOKEN',
        maxItems: 50,
    },
    {
        key: 'assistant.provider',
        group: 'Assistant',
        label: 'Assistant provider',
        help: 'The AI provider the dashboard assistant chats with. Automatic picks the first enabled provider that can chat.',
        type: 'select',
        default: '',
        env: 'AGENT_ASSISTANT_PROVIDER',
        scopes: ['global'],
        options: { from: 'providers' },
        allowEmpty: true,
    },
    {
        key: 'assistant.model',
        group: 'Assistant',
        label: 'Assistant model',
        help: 'The model the assistant uses. Automatic uses the provider’s default model.',
        type: 'select',
        default: '',
        env: 'AGENT_ASSISTANT_MODEL',
        scopes: ['global'],
        options: { from: 'models', providerSetting: 'assistant.provider' },
        requires: { key: 'assistant.provider', hint: 'Choose a provider first to see its models' },
        allowEmpty: true,
    },
    {
        key: 'orchestrator.mode',
        group: 'Orchestrator',
        label: 'Orchestrator mode',
        help: 'How far the orchestrator may go when it sees agents conflict or stall: watch nothing, only advise, or act (hold or interrupt).',
        type: 'select',
        default: 'advise',
        env: 'ORCHESTRATOR_MODE',
        scopes: ['global'],
        storage: 'orchestrator-mode',
        options: [opt('off', 'Off', 'Watches nothing'), opt('advise', 'Advise', 'Only tells people'), opt('act', 'Act', 'May hold or interrupt jobs')],
    },
    {
        key: 'orchestrator.intervalSeconds',
        group: 'Orchestrator',
        label: 'Check interval',
        help: 'How often the orchestrator looks at running agents. Takes effect when the controller restarts.',
        type: 'number',
        default: 30,
        env: 'ORCHESTRATOR_INTERVAL_SECONDS',
        scopes: ['global'],
        min: 10,
        max: 3600,
        step: 5,
        unit: 'seconds',
        requires: { key: 'orchestrator.mode', in: ['advise', 'act'], hint: 'Needs the orchestrator to be on' },
    },
    {
        key: 'limits.patchBytes',
        group: 'Limits',
        label: 'Largest patch',
        help: 'The biggest change an agent may produce in one job. Bigger patches are refused.',
        type: 'number',
        default: 10 * 1024 * 1024,
        env: 'AGENT_MAX_PATCH_BYTES',
        scopes: ['global'],
        min: 1024,
        max: 256 * 1024 * 1024,
        step: 1024,
        unit: 'bytes',
    },
    {
        key: 'limits.fileBytes',
        group: 'Limits',
        label: 'Largest file',
        help: 'The biggest single file an agent may read or write.',
        type: 'number',
        default: 5 * 1024 * 1024,
        env: 'AGENT_MAX_FILE_BYTES',
        scopes: ['global'],
        min: 1024,
        max: 256 * 1024 * 1024,
        step: 1024,
        unit: 'bytes',
    },
    {
        key: 'limits.maxConcurrent',
        group: 'Limits',
        label: 'Jobs at the same time',
        help: 'How many agent jobs may run at once across the whole platform; the rest wait in the queue.',
        type: 'number',
        default: 4,
        env: 'AGENT_GLOBAL_MAX_CONCURRENT',
        scopes: ['global'],
        min: 1,
        max: 100,
        step: 1,
        unit: 'jobs',
    },
    {
        key: 'limits.jobTimeoutSeconds',
        group: 'Limits',
        label: 'Job time limit',
        help: 'A job that runs longer than this is stopped.',
        type: 'number',
        default: 900,
        env: 'AGENT_JOB_TIMEOUT_SECONDS',
        scopes: ['global'],
        min: 30,
        max: 86400,
        step: 30,
        unit: 'seconds',
    },
    {
        key: 'budgets.monthlyUsd',
        group: 'Budgets',
        label: 'Monthly hard budget',
        help: 'What agent jobs may cost in a calendar month (UTC), in the cost currency. 0 means no limit. A project can set its own; the global value is the default for projects without one. New jobs are refused at 100% when the budget action blocks.',
        type: 'number',
        default: 0,
        scopes: ['global', 'project'],
        min: 0,
        max: 10_000_000,
        step: 1,
        unit: 'USD',
    },
    {
        key: 'budgets.softMonthlyUsd',
        group: 'Budgets',
        label: 'Monthly soft budget',
        help: 'An early-warning amount in the cost currency. 0 means only the hard budget alerts (at 50%, 80% and 100%).',
        type: 'number',
        default: 0,
        scopes: ['global', 'project'],
        min: 0,
        max: 10_000_000,
        step: 1,
        unit: 'USD',
    },
    {
        key: 'budgets.perJobUsd',
        group: 'Budgets',
        label: 'Default limit per job',
        help: 'A hard ceiling for a single job when the job has no cost limit of its own, in the cost currency. 0 means no default. The job soft limit is 80% of it.',
        type: 'number',
        default: 0,
        scopes: ['global', 'project'],
        min: 0,
        max: 1_000_000,
        step: 1,
        unit: 'USD',
    },
    {
        key: 'budgets.modelLimits',
        group: 'Budgets',
        label: 'Model limits',
        help: 'A monthly ceiling per model as model=usd (for example claude-opus-4=200). provider/model and prefix* forms work; * applies to every model. A model at its ceiling stops the job running on it.',
        type: 'list',
        default: [],
        scopes: ['global', 'project'],
        itemPattern: '[^=\\s]+=[0-9]+(\\.[0-9]+)?',
        itemHint: 'model=usd, such as gpt-4o=100',
        maxItems: 100,
    },
    {
        key: 'budgets.action',
        group: 'Budgets',
        label: 'When the budget is reached',
        help: 'Notify only posts orchestrator messages at 50%, 80% and 100%. Block (pause) also refuses new jobs for that project until next month. Cancel also stops the running jobs that cross the limit.',
        type: 'select',
        default: 'notify',
        scopes: ['global', 'project'],
        options: [opt('notify', 'Notify', 'Warn at 50%, 80% and 100%; jobs keep running'), opt('block', 'Pause', 'Refuse new jobs once the budget is reached'), opt('cancel', 'Cancel', 'Refuse new jobs and stop running jobs once the budget is reached')],
    },
    {
        key: 'costs.prices',
        group: 'Budgets',
        label: 'Model prices',
        help: 'USD per 1M tokens, one entry per model as model=input:output (for example gpt-4o=2.5:10). A trailing * matches a prefix (claude-*=3:15, provider/* too). Without an entry a model shows no cost; AGENT_MODEL_PRICES (JSON) is the fallback when this list is empty.',
        type: 'list',
        default: [],
        scopes: ['global'],
        itemPattern: '[^=\\s]+=[0-9]+(\\.[0-9]+)?:[0-9]+(\\.[0-9]+)?',
        itemHint: 'model=input:output, such as gpt-4o=2.5:10',
        maxItems: 200,
    },
    {
        key: 'costs.currency',
        group: 'Budgets',
        label: 'Currency label',
        help: 'The label shown next to costs. Prices and budgets are entered in this currency; nothing is converted.',
        type: 'text',
        default: 'USD',
        scopes: ['global'],
        maxLength: 8,
    },
    {
        key: 'notifications.webhookEnabled',
        group: 'Notifications',
        label: 'Deliver digests to the webhook',
        help: 'Let daily and weekly digests go to the address in AGENT_TEAM_NOTIFICATIONS_WEBHOOK. A person still chooses webhook delivery in their own notification preferences. Off stops every digest POST, including the admin Send button.',
        type: 'toggle',
        default: true,
        scopes: ['global'],
    },
];

export function findSetting(key: string): SettingDefinition | undefined {
    return SETTINGS.find((definition) => definition.key === key);
}

export const scopeAllowed = (definition: SettingDefinition, scope: string): boolean => (scope === 'global' ? true : definition.scopes.includes('project'));

/** `global`, or `<platform>:<project>`. */
export const SCOPE_PATTERN = /^(global|[a-z0-9][a-z0-9-]{0,40}:[^\s]{1,200})$/;
export const isValidScope = (scope: string): boolean => SCOPE_PATTERN.test(scope);

export function isSame(a: SettingValue | undefined | null, b: SettingValue | undefined | null): boolean {
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((entry, index) => entry === b[index]);
    return a === b;
}

// ------------------------------------------------------------------------------------------------ environment

const FALSE_WORDS = new Set(['0', 'false', 'off', 'no']);
const TRUE_WORDS = new Set(['1', 'true', 'on', 'yes']);

/** Read an environment value as the setting's type. `undefined` when it is unset, empty or not understood (then the default applies). */
export function parseEnvValue(definition: SettingDefinition, raw: string | undefined): SettingValue | undefined {
    if (raw === undefined) return undefined;
    const text = raw.trim();
    if (text === '' && definition.type !== 'select' && definition.type !== 'text' && definition.type !== 'url') return undefined;
    switch (definition.type) {
        case 'toggle': {
            const word = text.toLowerCase();
            if (FALSE_WORDS.has(word)) return false;
            if (TRUE_WORDS.has(word)) return true;
            return undefined;
        }
        case 'number': {
            const parsed = Number(text);
            return Number.isFinite(parsed) ? parsed : undefined;
        }
        case 'list':
        case 'multiselect':
            return text.split(',').map((entry) => entry.trim()).filter(Boolean);
        case 'select':
            if (text === '') return undefined;
            return definition.options && Array.isArray(definition.options) && !definition.options.some((option) => option.value === text) ? undefined : text;
        default:
            return text === '' ? undefined : text;
    }
}

// ------------------------------------------------------------------------------------------------ validation

/** The plugin-sdk field a definition validates as (static options only: dynamic ones are checked by the service). */
export function toConfigField(definition: SettingDefinition): ConfigField {
    const base = { key: 'value', label: definition.label };
    const staticOptions = Array.isArray(definition.options) ? definition.options : [];
    switch (definition.type) {
        case 'toggle':
            return { ...base, type: 'toggle' };
        case 'number':
            return { ...base, type: 'number', min: definition.min ?? 0, max: definition.max ?? Number.MAX_SAFE_INTEGER, step: definition.step, unit: definition.unit, required: true };
        case 'list':
            return { ...base, type: 'list', maxItems: definition.maxItems, itemPattern: definition.itemPattern, itemHint: definition.itemHint };
        case 'multiselect':
            return { ...base, type: 'multiselect', options: staticOptions as [SettingOption, ...SettingOption[]] };
        case 'url':
            return { ...base, type: 'url' };
        case 'text':
            return { ...base, type: 'text', maxLength: definition.maxLength };
        case 'select':
            return { ...base, type: 'select', options: staticOptions as [SettingOption, ...SettingOption[]] };
    }
}

export type Validation = { ok: true; value: SettingValue } | { ok: false; message: string };

/**
 * Check a value for a setting. `dynamicOptions` are the values currently on offer for `{ from }` selects (omit to skip that
 * check, e.g. when the lookup failed: a lookup failure must not stop an operator from saving a value they know is right).
 */
export function validateSetting(definition: SettingDefinition, input: unknown, dynamicOptions?: readonly string[]): Validation {
    const wrong = (message: string): Validation => ({ ok: false, message });
    if (input === undefined || input === null) return wrong('A value is required (use reset to go back to the default)');
    if (definition.type === 'select' && definition.allowEmpty && input === '') return { ok: true, value: '' };
    if (definition.type === 'url' && definition.allowEmpty && input === '') return { ok: true, value: '' };
    if (definition.type === 'select' && !Array.isArray(definition.options)) {
        if (typeof input !== 'string') return wrong('Must be text');
        if (dynamicOptions && !dynamicOptions.includes(input)) return wrong('Not one of the available options');
        return { ok: true, value: input };
    }
    const field = toConfigField(definition);
    const result = validateConfig([field], { value: input });
    if (!result.ok) return wrong(result.issues[0]?.message ?? 'Invalid value');
    const value = result.values.value;
    if (value === undefined) return wrong('A value is required');
    if (definition.type === 'list' && (value as string[]).length > (definition.maxItems ?? 100)) return wrong(`At most ${definition.maxItems ?? 100} entries`);
    if (definition.type === 'list' && definition.key === 'web.hosts') return { ok: true, value: (value as string[]).map((host) => host.toLowerCase()) };
    return { ok: true, value };
}

// ------------------------------------------------------------------------------------------------ resolution

export interface Resolved {
    value: SettingValue;
    source: SettingSource;
}

export interface ResolveInput {
    projectValue?: SettingValue | undefined;
    globalValue?: SettingValue | undefined;
    envRaw?: string | undefined;
}

/** project -> global -> env -> default. A project value counts only for settings that allow the project scope. */
export function resolveSetting(definition: SettingDefinition, input: ResolveInput): Resolved {
    if (input.projectValue !== undefined && definition.scopes.includes('project')) return { value: input.projectValue, source: 'project' };
    if (input.globalValue !== undefined) return { value: input.globalValue, source: 'global' };
    const fromEnv = definition.env ? parseEnvValue(definition, input.envRaw) : undefined;
    if (fromEnv !== undefined) return { value: fromEnv, source: 'env' };
    return { value: definition.default, source: 'default' };
}

/** Whether a dependency (`requires`) is satisfied by the dependency's effective value. */
export function requirementMet(requirement: SettingRequirement, value: SettingValue | undefined): boolean {
    if (value === undefined) return false;
    if (requirement.in) return !Array.isArray(value) && requirement.in.includes(value as string | boolean);
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return true;
    return value !== '';
}

// ------------------------------------------------------------------------------------------------ options shaping

export interface ProviderInfo {
    id: string;
    name: string;
    /** False when the plugin is installed but not enabled. */
    enabled: boolean;
    canChat?: boolean;
}

export const shapeProviderOptions = (providers: readonly ProviderInfo[]): SettingOption[] =>
    providers
        .filter((provider) => provider.enabled)
        .map((provider) => opt(provider.id, provider.name, provider.canChat === false ? 'Cannot hold a conversation' : undefined))
        .sort((a, b) => a.label.localeCompare(b.label));

export const shapeModelOptions = (models: ReadonlyArray<{ id: string; label: string }>): SettingOption[] => {
    const seen = new Set<string>();
    const out: SettingOption[] = [];
    for (const model of models) {
        if (!model.id || seen.has(model.id)) continue;
        seen.add(model.id);
        out.push(opt(model.id, model.label || model.id));
    }
    return out;
};

export const shapeMcpOptions = (servers: ReadonlyArray<{ name: string; enabled: boolean }>): SettingOption[] =>
    servers.map((server) => opt(server.name, server.name, server.enabled ? undefined : 'Disabled'));

export const shapeProjectOptions = (projects: ReadonlyArray<{ platform: string; id: string; title: string; platformName?: string }>): SettingOption[] =>
    projects.filter((project) => project.platform).map((project) => opt(`${project.platform}:${project.id}`, project.title, project.platformName));
