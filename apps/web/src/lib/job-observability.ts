/** Plain REST reads/writes for the job observability panels (trace, autopsy, branches, dependencies, cost breaker). */

import { apiBaseUrl } from './api';

export interface TraceSpan {
    id: string;
    name: string;
    kind: string;
    lane: string;
    parentId?: string;
    start: number;
    end: number;
    durationMs: number;
    depth: number;
    attempt: number;
    status: 'ok' | 'error' | 'running';
    parallel: boolean;
}

export interface TraceAgent {
    jobId: string;
    label: string;
    role: string | null;
    state: string | null;
    parentJobId: string | null;
    start: number;
    end: number;
    durationMs: number;
    spanCount: number;
}

export interface CrossAgentTrace {
    rootJobId: string;
    start: number;
    end: number;
    durationMs: number;
    agents: TraceAgent[];
    errors: number;
    waterfall: {
        spans: TraceSpan[];
        lanes: Array<{ id: string; start: number; end: number; durationMs: number; spanIds: string[] }>;
        maxConcurrency: number;
        retryCount: number;
        totalWaitMs: number;
    };
}

export interface FailureAutopsy {
    jobId: string;
    category: string;
    label: string;
    confidence: number;
    evidence: string[];
    suggestedAction: string;
    retriable: boolean;
    similar: Array<{
        jobId: string;
        repositoryFullName: string;
        role: string;
        failureKind: string | null;
        failureMessage: string | null;
        createdAt: string;
        category: string;
        score: number;
    }>;
}

export interface BranchOutcome {
    jobId: string;
    state: string;
    createdAt: string;
    finishedAt: string | null;
    durationMs: number | null;
    costUsd: number | null;
    failureKind: string | null;
    resultSummary: string | null;
    branchName: string | null;
}

export interface BranchLineage {
    source: BranchOutcome;
    branches: Array<BranchOutcome & { comparison: { verdict: 'improved' | 'regressed' | 'mixed' | 'same' | 'inconclusive'; changes: string[] } }>;
}

export interface DependencyNode {
    id: string;
    state: string;
    durationMs?: number | null;
    priority?: number | null;
    blockedBy: string[];
    blocks: string[];
    missingBlockers: string[];
    ready: boolean;
    waiting: boolean;
}

export interface DependencyGraph {
    jobId: string;
    focus: DependencyNode | null;
    graph: {
        nodes: DependencyNode[];
        edges: Array<{ blockerId: string; blockedId: string }>;
        cycles: string[][];
        ready: string[];
        blocked: string[];
        criticalPath: string[];
        criticalPathDurationMs: number;
    };
}

export interface CostBreakerStatus {
    jobId: string;
    scope: string;
    spentUsd: number;
    jobLimits: { softUsd?: number | null; hardUsd?: number | null } | null;
    project: { spentUsd: number; budgetUsd: number | null; percent: number | null; state: string; action: string };
    decision: {
        level: 'ok' | 'soft' | 'hard';
        action: 'continue' | 'warn' | 'stop';
        spentUsd: number;
        effectiveSoftUsd: number | null;
        effectiveHardUsd: number | null;
        percent: number | null;
        remainingUsd: number | null;
        message: string;
    };
}

const url = (jobId: string, path: string): string => `${apiBaseUrl}/agent-jobs/${encodeURIComponent(jobId)}/${path}`;

async function request<T>(jobId: string, path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url(jobId, path), { credentials: 'include', ...init });
    if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Request failed (${response.status})`);
    }
    return (await response.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const fetchTrace = (jobId: string): Promise<CrossAgentTrace> => request(jobId, 'trace');
export const fetchAutopsy = (jobId: string): Promise<FailureAutopsy> => request(jobId, 'autopsy');
export const fetchBranches = (jobId: string): Promise<BranchLineage> => request(jobId, 'branches');
export const createBranch = (jobId: string, input: { eventSeq?: number | null; checkpointId?: string | null; note?: string | null }) =>
    request<{ job: { id: string }; created: boolean }>(jobId, 'branches', json('POST', input));
export const fetchDependencies = (jobId: string): Promise<DependencyGraph> => request(jobId, 'dependencies');
export const addDependencies = (jobId: string, input: { blockedBy?: string[]; blocks?: string[] }): Promise<DependencyGraph> =>
    request(jobId, 'dependencies', json('POST', input));
export const removeDependency = (jobId: string, blockerId: string): Promise<DependencyGraph> =>
    request(jobId, `dependencies/${encodeURIComponent(blockerId)}`, { method: 'DELETE' });
export const fetchCostBreaker = (jobId: string): Promise<CostBreakerStatus> => request(jobId, 'cost-breaker');
export const setCostLimits = (jobId: string, limits: { softUsd: number | null; hardUsd: number | null }): Promise<CostBreakerStatus> =>
    request(jobId, 'cost-breaker', json('PUT', limits));
export const enforceCostBreaker = (jobId: string): Promise<{ stopped: boolean; decision: CostBreakerStatus['decision'] }> =>
    request(jobId, 'cost-breaker/enforce', { method: 'POST' });
