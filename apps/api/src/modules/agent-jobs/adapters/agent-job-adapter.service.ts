import type { AgentJobState } from '../interfaces/agent-job-state';

export type AgentJobTriggerView =
    | 'issue_label'
    | 'assigned'
    | 'issue_opened'
    | 'issue_comment'
    | 'manual'
    | 'retry'
    | 'mention'
    | 'pull_request'
    | 'sub_agent'
    | 'ci_fix';

export type AgentRoleView = 'issue_solver' | 'code_reviewer' | 'issue_triage' | 'qa_tester' | 'investigator';

export type AgentJobCleanupStateView = 'pending' | 'in_progress' | 'done' | 'failed';

export interface LinkedRefView {
    repositoryFullName: string;
    number: number;
    type: 'issue' | 'pull_request';
}

export interface AgentJobView {
    id: string;
    state: AgentJobState;
    trigger: AgentJobTriggerView;
    triggerActor: string | null;
    role: AgentRoleView;
    targetType: 'issue' | 'pull_request' | 'release' | 'commits' | 'repository' | 'diff' | 'text' | 'task';
    parentJobId: string | null;
    originConversationId: string | null;
    repositoryFullName: string;
    sourcePlugin: string;
    sourceScope: string;
    sourceRef: string;
    codePlugin: string;
    issueNumber: number;
    issueTitle: string | null;
    issueUrl: string | null;
    baseRef: string | null;
    baseSha: string | null;
    agentProvider: string | null;
    agentModel: string | null;
    workerId: string | null;
    /** Higher runs first; ties are broken by creation time. */
    priority: number;
    paused: boolean;
    workerRuntime: string | null;
    agentHostUrl: string | null;
    sessionUri: string | null;
    chatUri: string | null;
    attempts: number;
    maxAttempts: number;
    timeoutSeconds: number;
    branchName: string | null;
    pullRequestUrl: string | null;
    artifactPath: string | null;
    resultSummary: string | null;
    failureKind: string | null;
    failureMessage: string | null;
    validation: Record<string, unknown> | null;
    cleanupState: AgentJobCleanupStateView;
    cleanupAttempts: number;
    projectId: string | null;
    prompt: string | null;
    linkedRefs: LinkedRefView[];
    mentionedHandles: string[];
    lastHeartbeatAt: string | null;
    nextAttemptAt: string | null;
    pausedAt: string | null;
    createdAt: string;
    updatedAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
    waitingFor: 'answer' | 'access' | null;
}

function iso(value: Date | null | undefined): string | null {
    return value ? new Date(value).toISOString() : null;
}

/** Pure entity -> contract transform. No database access here. */
/** `refOf` writes the item the way its platform does (`PROJ-12`); the default is a repository-style reference. */
export function adaptAgentJob(job: Record<string, any>, refOf?: (job: Record<string, any>) => string): AgentJobView {
    const started = job.startedAt ? new Date(job.startedAt).getTime() : null;
    const finished = job.finishedAt ? new Date(job.finishedAt).getTime() : null;
    const durationMs = started ? (finished ?? Date.now()) - started : null;

    return {
        id: job.id,
        state: job.state,
        trigger: job.trigger,
        triggerActor: job.triggerActor ?? null,
        role: job.role ?? 'issue_solver',
        targetType: job.targetType ?? 'issue',
        parentJobId: job.parentJobId ?? null,
        originConversationId: job.originConversationId ?? null,
        repositoryFullName: job.repositoryFullName,
        sourcePlugin: job.sourcePlugin,
        sourceScope: job.sourceScope ?? job.repositoryFullName,
        sourceRef: refOf ? refOf(job) : `${job.sourceScope ?? job.repositoryFullName}#${job.issueNumber}`,
        codePlugin: job.codePlugin,
        issueNumber: job.issueNumber,
        issueTitle: job.issueTitle ?? null,
        issueUrl: job.issueUrl ?? null,
        baseRef: job.baseRef ?? null,
        baseSha: job.baseSha ?? null,
        agentProvider: job.agentProvider ?? null,
        agentModel: job.agentModel ?? null,
        workerId: job.workerId ?? null,
        priority: job.priority ?? 0,
        paused: job.paused === true,
        workerRuntime: job.workerRuntime ?? null,
        agentHostUrl: job.agentHostUrl ?? null,
        sessionUri: job.sessionUri ?? null,
        chatUri: job.chatUri ?? null,
        attempts: job.attempts ?? 0,
        maxAttempts: job.maxAttempts ?? 3,
        timeoutSeconds: job.timeoutSeconds ?? 900,
        branchName: job.branchName ?? null,
        pullRequestUrl: job.pullRequestUrl ?? null,
        artifactPath: job.artifactPath ?? null,
        resultSummary: job.resultSummary ?? null,
        failureKind: job.failureKind ?? null,
        failureMessage: job.failureMessage ?? null,
        validation: job.validation ?? null,
        cleanupState: job.cleanupState ?? 'pending',
        cleanupAttempts: job.cleanupAttempts ?? 0,
        projectId: null,
        prompt: job.prompt ?? null,
        linkedRefs: job.linkedRefs ?? [],
        mentionedHandles: job.mentionedHandles ?? [],
        lastHeartbeatAt: iso(job.lastHeartbeatAt),
        nextAttemptAt: iso(job.nextAttemptAt),
        pausedAt: iso(job.pausedAt),
        createdAt: iso(job.createdAt) as string,
        updatedAt: iso(job.updatedAt) as string,
        startedAt: iso(job.startedAt),
        finishedAt: iso(job.finishedAt),
        durationMs,
        // The controller knows about pending access requests and says so on the row it passes in; any other waiting job waits for an answer.
        waitingFor: job.state === 'WAITING_FOR_INPUT' ? (job.waitingFor === 'access' ? 'access' : 'answer') : null,
    };
}

export interface AgentRepositoryConfigView {
    sourcePlugin: string;
    id: string;
    repositoryFullName: string;
    projectId: string | null;
    enabled: boolean;
    baseBranch: string;
    triggerLabel: string;
    triggerOnIssueOpened: boolean;
    commentCommand: string;
    allowedActors: string[];
    mentionHandles: string[];
    roles: AgentRoleView[];
    scopeRepositories: string[];
    useInstallationId: number | null;
    autoReviewPullRequests: boolean;
    reviewLabel: string | null;
    createIssues: boolean;
    createSubAgents: boolean;
    maxSubAgents: number;
    agentProvider: string;
    agentImage: string | null;
    networkName: string | null;
    workerCpus: string;
    workerMemoryMb: number;
    workerPidsLimit: number;
    jobTimeoutSeconds: number;
    maxConcurrentJobs: number;
    publishDraftPr: boolean;
    agentModel: string | null;
    allowMention: boolean;
    allowLabel: boolean;
    allowAssignment: boolean;
    targetKinds: Array<'issue' | 'pull_request'>;
    requireLabels: string[];
    blockLabels: string[];
    followUp: 'off' | 'status' | 'detailed';
    dailyJobLimit: number;
    monthlyJobLimit: number;
    allowedProviders: string[];
    allowedModels: string[];
    allowedPaths: string[];
    blockedPaths: string[];
    followReplies: boolean;
    instructions: string;
    harness: string | null;
    harnessDocument: string | null;
    harnessDocumentVersion: number | null;
    allowAccessRequests: boolean;
    autonomy: 'interactive' | 'autonomous';
    maxSteps: number;
    toolPreset: 'full' | 'no-shell' | 'read-only';
    effort: 'auto' | 'quick' | 'standard' | 'thorough';
    mcpServers: Record<string, { enabled?: boolean; headers?: Record<string, string> }>;
    createdAt: string;
    updatedAt: string;
}

export function adaptAgentRepositoryConfig(config: Record<string, any>): AgentRepositoryConfigView {
    return {
        id: config.id,
        sourcePlugin: config.sourcePlugin ?? 'github',
        repositoryFullName: config.repositoryFullName,
        projectId: null,
        enabled: config.enabled ?? true,
        baseBranch: config.baseBranch ?? 'main',
        triggerLabel: config.triggerLabel ?? 'agent-ready',
        triggerOnIssueOpened: config.triggerOnIssueOpened ?? false,
        commentCommand: config.commentCommand ?? '/agent run',
        allowedActors: config.allowedActors ?? [],
        mentionHandles: config.mentionHandles ?? [],
        roles: config.roles ?? ['issue_solver'],
        scopeRepositories: config.scopeRepositories ?? [],
        useInstallationId: config.useInstallationId ?? null,
        autoReviewPullRequests: config.autoReviewPullRequests ?? false,
        reviewLabel: config.reviewLabel ?? null,
        createIssues: config.createIssues ?? false,
        createSubAgents: config.createSubAgents ?? false,
        maxSubAgents: config.maxSubAgents ?? 0,
        agentProvider: config.agentProvider ?? 'copilot',
        agentImage: config.agentImage ?? null,
        networkName: config.networkName ?? null,
        workerCpus: config.workerCpus ?? '1',
        workerMemoryMb: config.workerMemoryMb ?? 2048,
        workerPidsLimit: config.workerPidsLimit ?? 512,
        jobTimeoutSeconds: config.jobTimeoutSeconds ?? 900,
        maxConcurrentJobs: config.maxConcurrentJobs ?? 1,
        publishDraftPr: config.publishDraftPr ?? true,
        agentModel: config.agentModel ?? null,
        allowMention: config.allowMention ?? true,
        allowLabel: config.allowLabel ?? true,
        allowAssignment: config.allowAssignment ?? true,
        targetKinds: config.targetKinds ?? ['issue', 'pull_request'],
        requireLabels: config.requireLabels ?? [],
        blockLabels: config.blockLabels ?? [],
        followUp: config.followUp ?? 'status',
        dailyJobLimit: config.dailyJobLimit ?? 0,
        monthlyJobLimit: config.monthlyJobLimit ?? 0,
        allowedProviders: config.allowedProviders ?? [],
        allowedModels: config.allowedModels ?? [],
        allowedPaths: config.allowedPaths ?? [],
        blockedPaths: config.blockedPaths ?? [],
        followReplies: config.followReplies ?? false,
        instructions: config.instructions ?? '',
        harness: config.harness ?? null,
        harnessDocument: config.harnessDocument ?? null,
        harnessDocumentVersion: config.harnessDocumentVersion ?? null,
        allowAccessRequests: config.allowAccessRequests ?? true,
        autonomy: config.autonomy === 'autonomous' ? 'autonomous' : 'interactive',
        maxSteps: config.maxSteps ?? 200,
        toolPreset: config.toolPreset === 'no-shell' || config.toolPreset === 'read-only' ? config.toolPreset : 'full',
        effort: config.effort === 'quick' || config.effort === 'standard' || config.effort === 'thorough' ? config.effort : 'auto',
        mcpServers: config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {},
        createdAt: iso(config.createdAt) as string,
        updatedAt: iso(config.updatedAt) as string,
    };
}
