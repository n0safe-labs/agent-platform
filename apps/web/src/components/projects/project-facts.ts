import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ROLE_LABEL } from '@/lib/format';
import type { Binding, Config, Platform, ScopeRepo, Target } from './types';

type Outputs = InferContractRouterOutputs<AppContract>;
type SettingsOverview = Outputs['settings']['overview'];
type Setting = SettingsOverview['groups'][number]['settings'][number];
type Environment = Outputs['environments']['overview']['environments'][number];
type KnowledgeSource = Outputs['knowledge']['overview']['sources'][number];

/** Where a displayed policy value came from. Never claims a stored project value that is merely the default. */
export type PolicySource = 'project' | 'global' | 'environment' | 'default' | 'unset';

export const POLICY_SOURCE_LABEL: Record<PolicySource, string> = {
    project: 'Project override',
    global: 'Inherited · global',
    environment: 'Inherited · environment',
    default: 'Inherits default',
    unset: 'Not configured',
};

export interface Fact {
    key: string;
    label: string;
    value: string;
    detail?: string;
    source: PolicySource;
}

/** Where a project's code lives: itself, a bound repository, or nowhere yet. */
export interface CodeLocation {
    mode: 'self' | 'bound' | 'none';
    plugin: string;
    repository: string;
    label: string;
}

export function codeLocation(target: Target, binding: Binding | undefined, platform: Platform | undefined): CodeLocation {
    if (binding) {
        return binding.enabled
            ? { mode: 'bound', plugin: binding.codePlugin, repository: binding.codeRepository, label: binding.codeRepository }
            : { mode: 'none', plugin: binding.codePlugin, repository: binding.codeRepository, label: 'Binding turned off' };
    }
    if (platform?.provides.includes('code-host')) return { mode: 'self', plugin: target.platform, repository: target.id, label: 'This project' };
    return { mode: 'none', plugin: '', repository: '', label: 'No repository connected' };
}

/** The environment scope for a code repository, used to find environments registered against it. */
export function repositoryScope(code: CodeLocation): string | null {
    return code.mode !== 'none' && code.plugin && code.repository ? `repo:${code.plugin}:${code.repository}` : null;
}

function setting(settings: SettingsOverview | undefined, key: string): Setting | undefined {
    return settings?.groups.flatMap((group) => group.settings).find((entry) => entry.key === key);
}

function sourceOf(entry: Setting | undefined): PolicySource {
    if (!entry) return 'default';
    if (entry.source === 'project') return 'project';
    if (entry.source === 'global') return 'global';
    if (entry.source === 'env') return 'environment';
    return 'default';
}

function optionLabel(entry: Setting, value: unknown): string {
    const text = String(value);
    return entry.options?.find((option) => option.value === text)?.label ?? text;
}

const TOOL_PRESET: Record<Config['toolPreset'], string> = {
    full: 'Everything: files, shell, git checks and plan',
    'no-shell': 'No shell: files and checks, no commands',
    'read-only': 'Read-only: look, search and plan',
};

const AUTONOMY: Record<Config['autonomy'], string> = {
    interactive: 'Interactive: may ask people and request access',
    autonomous: 'Fully autonomous: decides alone, never waits',
};

/** What the agent may do here, each fact carrying the provenance of its value. */
export function policyFacts(config: Config, extras: ScopeRepo[], settings: SettingsOverview | undefined): Fact[] {
    const roles = config.roles.map((role) => ROLE_LABEL[role] ?? role).join(', ');
    const ways = [
        config.allowMention && 'mention',
        config.allowLabel && 'label',
        config.allowAssignment && 'assignment',
        config.triggerOnIssueOpened && 'new issues',
        config.autoReviewPullRequests && 'new pull requests',
        config.followReplies && 'replies',
    ].filter(Boolean).join(', ');
    const writes = extras.filter((repo) => repo.access === 'write').length;
    const autoApprove = setting(settings, 'agents.autoApprove');
    const web = setting(settings, 'web.mode');
    const mcp = Object.keys(config.mcpServers).length;
    const toolDefault = config.toolPreset === 'full' && mcp === 0;

    return [
        {
            key: 'roles',
            label: 'Kinds of work',
            value: roles || 'Not configured',
            source: config.roles.length === 1 && config.roles[0] === 'issue_solver' ? 'default' : 'project',
        },
        {
            key: 'triggers',
            label: 'How work starts',
            value: ways ? `Starts on ${ways}` : 'No way to start work',
            source: ways === 'mention, label, assignment' ? 'default' : 'project',
        },
        {
            key: 'repositories',
            label: 'Read and write access',
            value: extras.length ? `${extras.length - writes} read · ${writes} write` : 'This project only',
            ...(extras.length ? { detail: extras.map((repo) => `${repo.access}: ${repo.repository}`).join(', ') } : {}),
            source: extras.length ? 'project' : 'default',
        },
        {
            key: 'tools',
            label: 'Toolbox',
            value: TOOL_PRESET[config.toolPreset],
            detail: mcp ? `${mcp} per-project MCP server${mcp === 1 ? '' : 's'}` : 'MCP: inherits the global servers',
            source: toolDefault ? 'default' : 'project',
        },
        {
            key: 'steps',
            label: 'Step budget',
            value: `${config.maxSteps} model calls per run`,
            detail: `${Math.round(config.jobTimeoutSeconds / 60)} min limit · ${config.maxConcurrentJobs} job${config.maxConcurrentJobs === 1 ? '' : 's'} at once`,
            source: config.maxSteps === 200 ? 'default' : 'project',
        },
        {
            key: 'autonomy',
            label: 'Autonomy',
            value: AUTONOMY[config.autonomy],
            source: config.autonomy === 'interactive' ? 'default' : 'project',
        },
        {
            key: 'access',
            label: 'Repository access requests',
            value: config.allowAccessRequests ? 'The agent may ask; an administrator decides' : 'Not allowed',
            source: config.allowAccessRequests ? 'project' : 'default',
        },
        {
            key: 'auto-approve',
            label: 'Approved without a person',
            value: autoApprove && Array.isArray(autoApprove.value) && autoApprove.value.length ? autoApprove.value.map((value) => optionLabel(autoApprove, value)).join(', ') : 'Nothing is auto-approved',
            ...(autoApprove ? { detail: 'Effective value from this project or what it inherits' } : {}),
            source: sourceOf(autoApprove),
        },
        {
            key: 'web',
            label: 'Web access',
            value: web ? optionLabel(web, web.value) : 'Not configured',
            source: web ? sourceOf(web) : 'unset',
        },
    ];
}

/** Provider, model and harness, with the same rule: absent means inherited, not an empty badge. */
export function runtimeFacts(config: Config, nameOf: (id: string) => string): Fact[] {
    const allowed = [config.allowedProviders.length ? `${config.allowedProviders.length} provider${config.allowedProviders.length === 1 ? '' : 's'}` : null, config.allowedModels.length ? `${config.allowedModels.length} model${config.allowedModels.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
    return [
        {
            key: 'provider',
            label: 'Provider',
            value: nameOf(config.agentProvider),
            ...(config.allowedProviders.length || config.allowedModels.length ? { detail: `Choices limited to ${allowed}` } : {}),
            source: 'project',
        },
        {
            key: 'model',
            label: 'Model',
            value: config.agentModel ?? 'Inherits default',
            source: config.agentModel ? 'project' : 'default',
        },
        {
            key: 'harness',
            label: 'Harness',
            value: config.harness ? nameOf(config.harness) : 'Inherits default',
            source: config.harness ? 'project' : 'default',
        },
        {
            key: 'harness-document',
            label: 'Studio harness',
            value: config.harnessDocument ? `${config.harnessDocument}${config.harnessDocumentVersion ? ` v${config.harnessDocumentVersion}` : ' · current version'}` : 'Not configured',
            source: config.harnessDocument ? 'project' : 'unset',
        },
    ];
}

/** Knowledge sources this project can read: its own and the global ones every project inherits. */
export function scopeKnowledge(sources: KnowledgeSource[], scope: string): { own: KnowledgeSource[]; shared: KnowledgeSource[] } {
    return {
        own: sources.filter((source) => source.scope === scope),
        shared: sources.filter((source) => source.scope === 'global'),
    };
}

/** Environments registered for the project, its code repository, explicitly applying to either, or the organisation's. */
export function scopeEnvironments(environments: Environment[], scopes: string[]): Environment[] {
    const wanted = new Set(scopes.filter(Boolean));
    return environments.filter((environment) => environment.scope === 'global' || [environment.scope, ...environment.appliesTo].some((scope) => wanted.has(scope)));
}
