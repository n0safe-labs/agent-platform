import type { Dispatch } from 'react';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { WORKER_SIZES } from '@/lib/format';

type Outputs = InferContractRouterOutputs<AppContract>;
export type Config = Outputs['agentJobs']['listRepositories']['repositories'][number];
export type Binding = Outputs['bindings']['list']['bindings'][number];
export type Platform = Outputs['codeHost']['platforms']['platforms'][number];
export type ScopeRepo = Outputs['projects']['listRepositories']['repositories'][number];

/** The work scope being edited: a repository or board of a platform. */
export interface Target {
    platform: string;
    id: string;
    label: string;
    platformName: string;
    defaultBranch?: string | null;
}

export const keyOf = (platform: string, scope: string) => `${platform}\u0000${scope}`;

/** Everything the editor can change, kept in one object so the tabs stay small. */
export interface Draft {
    enabled: boolean;
    codeMode: 'self' | 'bound';
    codePlugin: string;
    codeRepository: string;
    codeBranch: string;
    roles: string[];
    kinds: string[];
    allowMention: boolean;
    allowLabel: boolean;
    allowAssignment: boolean;
    onOpened: boolean;
    autoReview: boolean;
    followReplies: boolean;
    commentCommand: string;
    actorMode: 'trusted' | 'listed';
    actors: string[];
    requireLabels: string[];
    blockLabels: string[];
    followUp: string;
    provider: string;
    model: string | null;
    harness: string;
    harnessDocument: string;
    harnessDocumentVersion: number | null;
    allowedProviders: string[];
    allowedModels: string[];
    concurrency: number;
    daily: number;
    monthly: number;
    timeout: number;
    size: string;
    pids: number;
    allowedPaths: string[];
    blockedPaths: string[];
    publishPr: boolean;
    createIssues: boolean;
    subAgents: boolean;
    maxSubAgents: number;
    instructions: string;
    allowAccessRequests: boolean;
    autonomy: 'interactive' | 'autonomous';
    maxSteps: number;
    toolPreset: 'full' | 'no-shell' | 'read-only';
    effort: 'auto' | 'quick' | 'standard' | 'thorough';
    /** Per-project MCP servers and the headers they need; empty = every globally enabled server. */
    mcpServers: Record<string, { enabled?: boolean; headers?: Record<string, string> }>;
}

export interface TabProps {
    draft: Draft;
    set: Dispatch<Partial<Draft>>;
    where: Target;
    platforms: Platform[];
}

function nearestSize(config?: Config): string {
    if (!config) return 'small';
    const exact = WORKER_SIZES.find((size) => size.cpus === config.workerCpus && size.memoryMb === config.workerMemoryMb);
    if (exact) return exact.id;
    return config.workerMemoryMb >= 8192 ? 'large' : config.workerMemoryMb >= 4096 ? 'medium' : 'small';
}

export function initialDraft(config: Config | undefined, binding: Binding | undefined, canSelf: boolean, firstCodePlatform: string): Draft {
    return {
        enabled: config?.enabled ?? true,
        codeMode: binding || !canSelf ? 'bound' : 'self',
        codePlugin: binding?.codePlugin ?? firstCodePlatform,
        codeRepository: binding?.codeRepository ?? '',
        codeBranch: binding?.baseBranch ?? '',
        roles: config?.roles ?? ['issue_solver'],
        kinds: config?.targetKinds ?? ['issue', 'pull_request'],
        allowMention: config?.allowMention ?? true,
        allowLabel: config?.allowLabel ?? true,
        allowAssignment: config?.allowAssignment ?? true,
        onOpened: config?.triggerOnIssueOpened ?? false,
        autoReview: config?.autoReviewPullRequests ?? false,
        followReplies: config?.followReplies ?? false,
        commentCommand: config?.commentCommand ?? '',
        actorMode: config?.allowedActors.length ? 'listed' : 'trusted',
        actors: config?.allowedActors ?? [],
        requireLabels: config?.requireLabels ?? [],
        blockLabels: config?.blockLabels ?? [],
        followUp: config?.followUp ?? 'status',
        // The stored provider may be an id the plugin no longer uses: `ProviderFields` resolves it with the server's aliases.
        provider: config?.agentProvider ?? 'copilot-cli',
        model: config?.agentModel ?? null,
        harness: config?.harness ?? '',
        harnessDocument: config?.harnessDocument ?? '',
        harnessDocumentVersion: config?.harnessDocumentVersion ?? null,
        allowedProviders: config?.allowedProviders ?? [],
        allowedModels: config?.allowedModels ?? [],
        concurrency: config?.maxConcurrentJobs ?? 1,
        daily: config?.dailyJobLimit ?? 0,
        monthly: config?.monthlyJobLimit ?? 0,
        timeout: config?.jobTimeoutSeconds ?? 900,
        size: nearestSize(config),
        pids: config?.workerPidsLimit ?? 512,
        allowedPaths: config?.allowedPaths ?? [],
        blockedPaths: config?.blockedPaths ?? [],
        publishPr: config?.publishDraftPr ?? true,
        createIssues: config?.createIssues ?? false,
        subAgents: config?.createSubAgents ?? false,
        maxSubAgents: config?.maxSubAgents && config.maxSubAgents > 0 ? config.maxSubAgents : 2,
        instructions: config?.instructions ?? '',
        allowAccessRequests: config?.allowAccessRequests ?? false,
        autonomy: config?.autonomy === 'autonomous' ? 'autonomous' : 'interactive',
        maxSteps: config?.maxSteps ?? 200,
        toolPreset: config?.toolPreset ?? 'full',
        effort: config?.effort ?? 'auto',
        mcpServers: config?.mcpServers ?? {},
    };
}
