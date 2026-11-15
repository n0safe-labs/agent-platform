/** Shapes returned by the Agent Platform API. Kept deliberately open (`[key: string]: unknown`) so a newer server can add fields without breaking the client. */

export interface AgentJobSummary {
    id: string;
    state: string;
    trigger: string;
    role: string;
    targetType: string;
    repositoryFullName: string;
    issueNumber: number;
    issueTitle: string | null;
    issueUrl: string | null;
    priority?: number;
    paused?: boolean;
    attempts: number;
    maxAttempts: number;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
    [key: string]: unknown;
}

export interface AgentJobDetail extends AgentJobSummary {
    projectId: string | null;
    resultSummary: string | null;
    prompt: string | null;
    [key: string]: unknown;
}

export interface AgentJobList {
    jobs: AgentJobSummary[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
}

export interface AgentJobEvent {
    id: string;
    seq: number;
    type: string;
    level: 'debug' | 'info' | 'warn' | 'error';
    message: string | null;
    payload: Record<string, unknown> | null;
    createdAt: string;
    [key: string]: unknown;
}

export interface AgentJobCheckpoint {
    id: string;
    jobId: string;
    step: number;
    state: Record<string, unknown>;
    createdAt: string;
    [key: string]: unknown;
}

export interface AgentJobListParams {
    repositoryFullName?: string;
    projectId?: string;
    issueNumber?: number;
    query?: string;
    conversationId?: string;
    state?: string;
    trigger?: string;
    limit?: number;
    offset?: number;
    sortBy?: 'createdAt' | 'updatedAt' | 'startedAt' | 'finishedAt';
    sortOrder?: 'asc' | 'desc';
}

export interface CreateAgentJobInput {
    repositoryFullName: string;
    issueNumber: number;
    platform?: string;
    targetType?: 'issue' | 'pull_request';
    issueTitle?: string;
    issueUrl?: string;
    baseRef?: string;
    prompt?: string;
    agentProvider?: string;
    role?: 'issue_solver' | 'code_reviewer' | 'issue_triage' | 'qa_tester' | 'investigator';
    idempotencyKey?: string;
    priority?: number;
    [key: string]: unknown;
}

export type AgentJobKind = 'note' | 'question' | 'warning';

export interface AgentDocument {
    id: string;
    kind: string;
    scope: string;
    key: string;
    version: number;
    data: Record<string, unknown>;
    createdBy: string | null;
    createdAt: string;
    updatedAt: string;
    [key: string]: unknown;
}

export interface AgentDocumentAddress {
    kind: string;
    key: string;
    scope?: string;
    version?: number;
}

export interface PutAgentDocumentInput {
    kind: string;
    key: string;
    scope?: string;
    data: Record<string, unknown>;
}

export interface AssistantConversation {
    id: string;
    title: string;
    scope: string | null;
    messageCount: number;
    busy: boolean;
    pinned: boolean;
    updatedAt: string;
    [key: string]: unknown;
}

export interface AssistantMessage {
    id: string;
    conversationId: string;
    role: 'user' | 'assistant' | 'tool';
    content: string;
    toolName: string | null;
    actions: Array<Record<string, unknown>>;
    suggestions: string[];
    feedback: 'up' | 'down' | null;
    createdAt: string;
    [key: string]: unknown;
}

export interface AssistantThread {
    conversation: AssistantConversation;
    messages: AssistantMessage[];
}

export interface AssistantSearchHit {
    conversationId: string;
    conversationTitle: string;
    messageId: string;
    role: 'user' | 'assistant';
    snippet: string;
    createdAt: string;
    [key: string]: unknown;
}

export interface AssistantSendInput {
    text: string;
    conversationId?: string;
    scope?: string;
}

export interface AssistantExportShare {
    filename: string;
    markdown: string;
    redactions: number;
}
