import type { AgentRole } from '../utils/roles';
import { AGENT_ROLES } from '../utils/roles';

/**
 * Policy engine. Pure and unit tested.
 *
 * A repository policy says what the bot may do there. A project overlay (one per code-host project/board) can only
 * NARROW that (fewer roles/triggers/kinds, more required or blocked labels, lower limits) or pick a provider/model.
 * When an item belongs to several projects every overlay applies, and the most restrictive value wins.
 */

export type TargetKind = 'issue' | 'pull_request';
export type FollowUp = 'off' | 'status' | 'detailed';
/** How work arrives, as far as policy is concerned. */
export type PolicyTrigger = 'mention' | 'label' | 'assignment' | 'manual' | 'other';

export const TARGET_KINDS: readonly TargetKind[] = ['issue', 'pull_request'];
export const FOLLOW_UPS: readonly FollowUp[] = ['off', 'status', 'detailed'];

export interface EffectivePolicy {
    enabled: boolean;
    roles: AgentRole[];
    allowMention: boolean;
    allowLabel: boolean;
    allowAssignment: boolean;
    targetKinds: TargetKind[];
    requireLabels: string[];
    blockLabels: string[];
    agentProvider: string;
    agentModel: string | null;
    publishDraftPr: boolean;
    createIssues: boolean;
    createSubAgents: boolean;
    maxSubAgents: number;
    followUp: FollowUp;
    jobTimeoutSeconds: number;
    dailyJobLimit: number;
    monthlyJobLimit: number;
    /** Providers / models a job may use (empty = any). The chosen provider and model must be in these lists. */
    allowedProviders: string[];
    allowedModels: string[];
    /** Files a job may change: when `allowedPaths` is set only those, and never `blockedPaths`. See paths.ts. */
    allowedPaths: string[];
    blockedPaths: string[];
    /** Native tools the run may use (empty = any). The deny list also refuses MCP servers by name. */
    allowedTools: string[];
    blockedTools: string[];
    /** Outbound hostnames the run may reach (empty = inherit the web settings). */
    allowedWebHosts: string[];
    /** Capability kinds the run may ask for (empty = any). */
    allowedCapabilities: string[];
    /** Also react to replies on threads the bot already works on, without a new mention. */
    followReplies: boolean;
    /** Projects whose overlays were applied (for display and audit). */
    appliedProjects: Array<{ id: string; title: string }>;
    /** The AI routing rule that chose the provider/model, when one did (audit: why this provider). */
    routedBy: { id: string; name: string } | null;
}

/** What a project overlay may set. Everything is optional: an absent key inherits the repository policy. */
export interface ProjectOverrides {
    roles?: AgentRole[];
    allowMention?: boolean;
    allowLabel?: boolean;
    allowAssignment?: boolean;
    targetKinds?: TargetKind[];
    requireLabels?: string[];
    blockLabels?: string[];
    agentProvider?: string;
    agentModel?: string | null;
    publishDraftPr?: boolean;
    createIssues?: boolean;
    createSubAgents?: boolean;
    maxSubAgents?: number;
    followUp?: FollowUp;
    jobTimeoutSeconds?: number;
    /** Most jobs per rolling 24h for items of this project's repositories (narrows the repository limit). */
    dailyJobLimit?: number;
    monthlyJobLimit?: number;
    /** Narrow the providers/models the repository allows (intersection). */
    allowedProviders?: string[];
    allowedModels?: string[];
    /** Extra paths no job may touch (added to the repository's). */
    blockedPaths?: string[];
    followReplies?: boolean;
    /** Narrow the native toolbox (intersection). The deny list also refuses MCP servers by name. */
    allowedTools?: string[];
    blockedTools?: string[];
    /** Narrow the outbound hosts of the web (intersection with the project's list). */
    allowedWebHosts?: string[];
    /** Narrow which capability kinds may be asked for (intersection). */
    allowedCapabilities?: string[];
}

export interface ProjectOverlay {
    projectId: string;
    title: string;
    enabled: boolean;
    overrides: ProjectOverrides;
}

/** The columns of a repository config that policy reads. */
export interface RepositoryPolicyInput {
    enabled?: boolean | null;
    roles?: string[] | null;
    allowMention?: boolean | null;
    allowLabel?: boolean | null;
    allowAssignment?: boolean | null;
    targetKinds?: string[] | null;
    requireLabels?: string[] | null;
    blockLabels?: string[] | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    publishDraftPr?: boolean | null;
    createIssues?: boolean | null;
    createSubAgents?: boolean | null;
    maxSubAgents?: number | null;
    followUp?: string | null;
    jobTimeoutSeconds?: number | null;
    dailyJobLimit?: number | null;
    monthlyJobLimit?: number | null;
    allowedProviders?: string[] | null;
    allowedModels?: string[] | null;
    allowedPaths?: string[] | null;
    blockedPaths?: string[] | null;
    followReplies?: boolean | null;
    allowedTools?: string[] | null;
    blockedTools?: string[] | null;
    allowedWebHosts?: string[] | null;
    allowedCapabilities?: string[] | null;
}

const isRole = (value: string): value is AgentRole => (AGENT_ROLES as readonly string[]).includes(value);
const isKind = (value: string): value is TargetKind => (TARGET_KINDS as readonly string[]).includes(value);
const isFollowUp = (value: string): value is FollowUp => (FOLLOW_UPS as readonly string[]).includes(value);
const lower = (values: string[]) => values.map((value) => value.trim().toLowerCase()).filter(Boolean);
const uniq = <T>(values: T[]) => [...new Set(values)];

/** The repository policy. A repository without a config is disabled: nothing runs unless explicitly turned on. */
export function policyFromConfig(config: RepositoryPolicyInput | null | undefined): EffectivePolicy {
    return {
        enabled: config?.enabled ?? false,
        roles: (config?.roles ?? ['issue_solver']).filter(isRole),
        allowMention: config?.allowMention ?? true,
        allowLabel: config?.allowLabel ?? true,
        allowAssignment: config?.allowAssignment ?? true,
        targetKinds: (config?.targetKinds ?? [...TARGET_KINDS]).filter(isKind),
        requireLabels: config?.requireLabels ?? [],
        blockLabels: config?.blockLabels ?? [],
        agentProvider: config?.agentProvider ?? 'copilotcli',
        agentModel: config?.agentModel ?? null,
        publishDraftPr: config?.publishDraftPr ?? true,
        createIssues: config?.createIssues ?? false,
        createSubAgents: config?.createSubAgents ?? false,
        maxSubAgents: config?.maxSubAgents ?? 0,
        followUp: config?.followUp && isFollowUp(config.followUp) ? config.followUp : 'status',
        jobTimeoutSeconds: config?.jobTimeoutSeconds ?? 900,
        dailyJobLimit: config?.dailyJobLimit ?? 0,
        monthlyJobLimit: config?.monthlyJobLimit ?? 0,
        allowedProviders: config?.allowedProviders ?? [],
        allowedModels: config?.allowedModels ?? [],
        allowedPaths: config?.allowedPaths ?? [],
        blockedPaths: config?.blockedPaths ?? [],
        allowedTools: config?.allowedTools ?? [],
        blockedTools: config?.blockedTools ?? [],
        allowedWebHosts: (config?.allowedWebHosts ?? []).map((host) => host.trim().toLowerCase()).filter(Boolean),
        allowedCapabilities: config?.allowedCapabilities ?? [],
        followReplies: config?.followReplies ?? false,
        appliedProjects: [],
        routedBy: null,
    };
}

/** Intersection of two allow-lists where an empty list means "anything". An empty result means nothing is allowed. */
function narrow(current: string[], next: string[]): string[] {
    if (!current.length) return uniq(next);
    const kept = current.filter((entry) => next.includes(entry));
    return kept.length ? kept : ['\u0000none']; // disjoint: nothing is allowed, which must not read as "anything"
}

const FOLLOW_UP_RANK: Record<FollowUp, number> = { off: 0, status: 1, detailed: 2 };

/** Applies project overlays to a repository policy. Overlays only narrow (see the module comment). */
export function resolvePolicy(base: EffectivePolicy, overlays: ProjectOverlay[]): EffectivePolicy {
    // Deterministic regardless of the order the host lists projects in.
    const ordered = [...overlays].sort((a, b) => a.projectId.localeCompare(b.projectId));
    const policy: EffectivePolicy = { ...base, appliedProjects: ordered.map((overlay) => ({ id: overlay.projectId, title: overlay.title })) };

    let providerChosen = false;
    let modelChosen = false;
    for (const overlay of ordered) {
        const o = overlay.overrides;
        if (!overlay.enabled) policy.enabled = false;
        if (o.roles) policy.roles = policy.roles.filter((role) => o.roles!.includes(role));
        if (o.targetKinds) policy.targetKinds = policy.targetKinds.filter((kind) => o.targetKinds!.includes(kind));
        if (o.allowMention === false) policy.allowMention = false;
        if (o.allowLabel === false) policy.allowLabel = false;
        if (o.allowAssignment === false) policy.allowAssignment = false;
        if (o.blockLabels?.length) policy.blockLabels = uniq([...policy.blockLabels, ...o.blockLabels]);
        // Required labels accumulate too: an item must satisfy the repository's AND each project's requirement.
        if (o.requireLabels?.length) policy.requireLabels = uniq([...policy.requireLabels, ...o.requireLabels]);
        if (o.publishDraftPr === false) policy.publishDraftPr = false;
        if (o.createIssues === false) policy.createIssues = false;
        if (o.createSubAgents === false) policy.createSubAgents = false;
        if (o.maxSubAgents !== undefined) policy.maxSubAgents = Math.min(policy.maxSubAgents, o.maxSubAgents);
        if (o.jobTimeoutSeconds !== undefined) policy.jobTimeoutSeconds = Math.min(policy.jobTimeoutSeconds, o.jobTimeoutSeconds);
        // 0 means "unlimited", so the narrowest limit is the smallest non-zero one.
        if (o.dailyJobLimit) policy.dailyJobLimit = policy.dailyJobLimit > 0 ? Math.min(policy.dailyJobLimit, o.dailyJobLimit) : o.dailyJobLimit;
        if (o.monthlyJobLimit) policy.monthlyJobLimit = policy.monthlyJobLimit > 0 ? Math.min(policy.monthlyJobLimit, o.monthlyJobLimit) : o.monthlyJobLimit;
        if (o.allowedProviders?.length) policy.allowedProviders = narrow(policy.allowedProviders, o.allowedProviders);
        if (o.allowedModels?.length) policy.allowedModels = narrow(policy.allowedModels, o.allowedModels);
        if (o.blockedPaths?.length) policy.blockedPaths = uniq([...policy.blockedPaths, ...o.blockedPaths]);
        if (o.allowedTools?.length) policy.allowedTools = narrow(policy.allowedTools, o.allowedTools);
        if (o.blockedTools?.length) policy.blockedTools = uniq([...policy.blockedTools, ...o.blockedTools]);
        if (o.allowedWebHosts?.length) policy.allowedWebHosts = narrow(policy.allowedWebHosts, o.allowedWebHosts.map((host) => host.trim().toLowerCase()));
        if (o.allowedCapabilities?.length) policy.allowedCapabilities = narrow(policy.allowedCapabilities, o.allowedCapabilities);
        if (o.followReplies === false) policy.followReplies = false;
        if (o.followUp && FOLLOW_UP_RANK[o.followUp] < FOLLOW_UP_RANK[policy.followUp]) policy.followUp = o.followUp;
        // Provider and model are choices, not permissions: the first project (by id) that picks one decides.
        if (o.agentProvider && !providerChosen) {
            providerChosen = true;
            policy.agentProvider = o.agentProvider;
            policy.agentModel = o.agentModel ?? null;
        } else if (o.agentModel && !providerChosen && !modelChosen) {
            modelChosen = true;
            policy.agentModel = o.agentModel;
        }
    }
    if (!policy.createIssues) policy.createSubAgents = false;
    if (!policy.createSubAgents) policy.maxSubAgents = 0;
    return policy;
}

export interface Subject {
    kind: TargetKind;
    labels: string[];
    trigger?: PolicyTrigger;
}

export type Eligibility =
    | { ok: true }
    | { ok: false; code: 'disabled' | 'kind' | 'trigger' | 'blocked-label' | 'missing-label' | 'role' | 'provider' | 'target'; reason: string };

/**
 * Whether the policy's allow-lists let a job use this provider and model. `normalize` maps stored provider ids to
 * plugin ids (legacy names), so both sides of the comparison are the same kind of id.
 */
export function providerAllowed(policy: EffectivePolicy, normalize: (id: string) => string = (id) => id): string | null {
    if (policy.allowedProviders.length) {
        const allowed = policy.allowedProviders.map(normalize);
        if (!allowed.includes(normalize(policy.agentProvider))) return `The policy does not allow the AI provider “${policy.agentProvider}” here`;
    }
    if (policy.allowedModels.length && policy.agentModel && !policy.allowedModels.includes(policy.agentModel)) {
        return `The policy does not allow the model “${policy.agentModel}” here`;
    }
    if (policy.allowedModels.length && !policy.agentModel) return 'The policy only allows specific models: pick one';
    return null;
}

/** Roles the policy lets the bot take for this kind of item. */
export function rolesFor(policy: EffectivePolicy, kind: TargetKind): AgentRole[] {
    const forKind: AgentRole[] = kind === 'pull_request' ? ['code_reviewer'] : ['issue_solver', 'issue_triage'];
    return forKind.filter((role) => policy.roles.includes(role));
}

/** Whether the policy lets the bot take this item. The same function gates webhooks, manual assignment and the pickers. */
export function checkEligibility(policy: EffectivePolicy, subject: Subject, role?: AgentRole): Eligibility {
    const where = policy.appliedProjects.length ? ` (project ${policy.appliedProjects.map((project) => `“${project.title}”`).join(', ')})` : '';
    if (!policy.enabled) return { ok: false, code: 'disabled', reason: `The bot is turned off here${where}` };
    if (!policy.targetKinds.includes(subject.kind)) {
        return { ok: false, code: 'kind', reason: `The policy does not let the bot work on ${subject.kind === 'pull_request' ? 'pull requests' : 'issues'}${where}` };
    }
    const trigger = subject.trigger ?? 'other';
    if (
        (trigger === 'mention' && !policy.allowMention) ||
        (trigger === 'label' && !policy.allowLabel) ||
        (trigger === 'assignment' && !policy.allowAssignment)
    ) {
        return { ok: false, code: 'trigger', reason: `Starting work by ${trigger} is turned off${where}` };
    }
    const labels = lower(subject.labels);
    const blocked = lower(policy.blockLabels).find((label) => labels.includes(label));
    if (blocked) return { ok: false, code: 'blocked-label', reason: `Blocked by the “${blocked}” label${where}` };
    const required = lower(policy.requireLabels);
    if (required.length && !required.some((label) => labels.includes(label))) {
        return { ok: false, code: 'missing-label', reason: `Needs one of the labels: ${policy.requireLabels.join(', ')}${where}` };
    }
    const allowed = rolesFor(policy, subject.kind);
    if (!allowed.length || (role && !allowed.includes(role))) {
        return { ok: false, code: 'role', reason: `The policy does not allow this kind of work on ${subject.kind === 'pull_request' ? 'pull requests' : 'issues'}${where}` };
    }
    return { ok: true };
}

/**
 * The narrowing a stored policy snapshot carries for tools, the web and capabilities. Older snapshots have none; values are
 * re-checked here because the snapshot is stored JSON.
 */
export function restrictionsOf(snapshot: Record<string, unknown> | null | undefined): {
    allowedTools: string[];
    blockedTools: string[];
    allowedWebHosts: string[];
    allowedCapabilities: string[];
} {
    const strings = (value: unknown, lower = false) =>
        Array.isArray(value)
            ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((entry) => (lower ? entry.trim().toLowerCase() : entry.trim())))].slice(0, 100)
            : [];
    return {
        allowedTools: strings(snapshot?.allowedTools),
        blockedTools: strings(snapshot?.blockedTools),
        allowedWebHosts: strings(snapshot?.allowedWebHosts, true),
        allowedCapabilities: strings(snapshot?.allowedCapabilities),
    };
}

/**
 * A job runs under the policy that allowed it (stored when it was created), not whatever the repository says later,
 * so project overlays keep applying to work already queued. Only the permissions the run itself consults are merged.
 */
export function applySnapshot<T extends { publishDraftPr?: boolean; createIssues?: boolean; createSubAgents?: boolean; maxSubAgents?: number }>(
    config: T | null,
    snapshot: Record<string, unknown> | null | undefined,
): T | null {
    if (!config || !snapshot) return config;
    const bool = (key: string, current: boolean | undefined) => (snapshot[key] === false ? false : current);
    return {
        ...config,
        publishDraftPr: bool('publishDraftPr', config.publishDraftPr),
        createIssues: bool('createIssues', config.createIssues),
        createSubAgents: bool('createSubAgents', config.createSubAgents),
        maxSubAgents: typeof snapshot.maxSubAgents === 'number' ? Math.min(config.maxSubAgents ?? 0, snapshot.maxSubAgents) : config.maxSubAgents,
    };
}
