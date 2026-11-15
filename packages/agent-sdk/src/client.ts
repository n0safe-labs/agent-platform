import { AgentApiError, errorFromResponse } from './errors';
import type { CredentialsMode, FetchLike } from './fetch';
import { subscribeJobEvents as subscribe, type JobEventSubscribeOptions } from './sse';
import type {
    AgentDocument,
    AgentDocumentAddress,
    AgentJobCheckpoint,
    AgentJobDetail,
    AgentJobEvent,
    AgentJobKind,
    AgentJobList,
    AgentJobListParams,
    AssistantConversation,
    AssistantExportShare,
    AssistantMessage,
    AssistantSearchHit,
    AssistantSendInput,
    AssistantThread,
    CreateAgentJobInput,
    PutAgentDocumentInput,
} from './types';
import { buildUrl } from './url';

export interface AgentSdkOptions {
    /** API origin, optionally with a path prefix. Default `http://localhost:9005`. */
    baseUrl?: string;
    /** `Authorization: Bearer <token>` mode. */
    token?: string;
    /** Raw `Cookie` header mode (for scripts holding a session cookie). `token` wins when both are set. */
    cookie?: string;
    /** Browser cookie mode: `include` sends the session cookie cross-origin. No effect on the explicit `cookie` header. */
    credentials?: CredentialsMode;
    headers?: Record<string, string>;
    /** Injectable for tests and for runtimes whose fetch has a different shape. */
    fetch?: FetchLike;
}

interface RequestOptions {
    query?: Record<string, unknown>;
    body?: unknown;
    signal?: AbortSignal;
}

const DEFAULT_BASE_URL = 'http://localhost:9005';

/**
 * Dependency-free client for the Agent Platform API.
 *
 * Paths are the contract routes themselves (`/agent-jobs/list`, `/documents/put`), so this client
 * also works against any deployment that exposes the oRPC OpenAPI routes.
 */
export class AgentSdk {
    readonly baseUrl: string;
    private readonly token: string | undefined;
    private readonly cookie: string | undefined;
    private readonly credentials: CredentialsMode | undefined;
    private readonly customHeaders: Record<string, string>;
    private readonly fetchImpl: FetchLike;

    constructor(options: AgentSdkOptions = {}) {
        this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
        this.token = options.token;
        this.cookie = options.cookie;
        this.credentials = options.credentials;
        this.customHeaders = options.headers ?? {};
        this.fetchImpl = options.fetch ?? globalThis.fetch;
    }

    private commonHeaders(): Record<string, string> {
        const headers: Record<string, string> = { ...this.customHeaders };
        if (this.token) headers.authorization = `Bearer ${this.token}`;
        else if (this.cookie) headers.cookie = this.cookie;
        return headers;
    }

    private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
        const headers: Record<string, string> = { ...this.commonHeaders(), accept: 'application/json' };
        if (options.body !== undefined) headers['content-type'] = 'application/json';
        const response = await this.fetchImpl(buildUrl(this.baseUrl, path, options.query), {
            method,
            headers,
            credentials: this.credentials,
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
            signal: options.signal,
        });
        if (!response.ok) throw await errorFromResponse(response);
        if (response.status === 204) return undefined as T;
        const text = await response.text();
        if (text.trim() === '') return undefined as T;
        try {
            return JSON.parse(text) as T;
        } catch {
            throw new AgentApiError({ status: response.status, code: 'INVALID_RESPONSE', message: 'The API returned a body that is not JSON', body: text });
        }
    }

    readonly jobs = {
        list: (params: AgentJobListParams = {}, signal?: AbortSignal): Promise<AgentJobList> =>
            this.request('GET', '/agent-jobs/list', { query: { ...params }, signal }),

        get: (jobId: string, signal?: AbortSignal): Promise<{ job: AgentJobDetail }> =>
            this.request('GET', '/agent-jobs/get', { query: { jobId }, signal }),

        create: (input: CreateAgentJobInput, signal?: AbortSignal): Promise<{ job: AgentJobDetail; created: boolean }> =>
            this.request('POST', '/agent-jobs/create', { body: input, signal }),

        cancel: (jobId: string, reason?: string, signal?: AbortSignal): Promise<{ job: AgentJobDetail }> =>
            this.request('POST', '/agent-jobs/cancel', { body: { jobId, reason }, signal }),

        retry: (
            jobId: string,
            options: { note?: string; autonomy?: 'interactive' | 'autonomous' } = {},
            signal?: AbortSignal,
        ): Promise<{ job: AgentJobDetail }> => this.request('POST', '/agent-jobs/retry', { body: { jobId, ...options }, signal }),

        steer: (jobId: string, text: string, kind?: AgentJobKind, signal?: AbortSignal): Promise<{ job: AgentJobDetail }> =>
            this.request('POST', '/agent-jobs/steer', { body: { jobId, text, kind }, signal }),

        pause: (jobId: string, reason?: string, signal?: AbortSignal): Promise<{ job: AgentJobDetail }> =>
            this.request('POST', '/agent-jobs/pause', { body: { jobId, reason }, signal }),

        resume: (jobId: string, signal?: AbortSignal): Promise<{ job: AgentJobDetail }> =>
            this.request('POST', '/agent-jobs/resume', { body: { jobId }, signal }),

        setPriority: (jobId: string, priority: number, signal?: AbortSignal): Promise<{ job: AgentJobDetail }> =>
            this.request('POST', '/agent-jobs/set-priority', { body: { jobId, priority }, signal }),

        replay: (jobId: string, note?: string, signal?: AbortSignal): Promise<{ job: AgentJobDetail; created: boolean }> =>
            this.request('POST', '/agent-jobs/replay', { body: { jobId, note }, signal }),

        checkpoints: (jobId: string, signal?: AbortSignal): Promise<{ checkpoints: AgentJobCheckpoint[] }> =>
            this.request('GET', '/agent-jobs/checkpoints', { query: { jobId }, signal }),
    };

    readonly documents = {
        list: (params: { kind?: string; scope?: string } = {}, signal?: AbortSignal): Promise<{ documents: AgentDocument[] }> =>
            this.request('GET', '/documents/list', { query: params, signal }),

        get: (address: AgentDocumentAddress, signal?: AbortSignal): Promise<{ document: AgentDocument }> =>
            this.request('GET', '/documents/get', { query: { ...address }, signal }),

        put: (input: PutAgentDocumentInput, signal?: AbortSignal): Promise<{ document: AgentDocument }> =>
            this.request('POST', '/documents/put', { body: input, signal }),

        versions: (address: AgentDocumentAddress, signal?: AbortSignal): Promise<{ documents: AgentDocument[] }> =>
            this.request('GET', '/documents/versions', { query: { ...address }, signal }),

        remove: (address: AgentDocumentAddress, signal?: AbortSignal): Promise<{ removed: number }> =>
            this.request('POST', '/documents/remove', { body: address, signal }),
    };

    readonly assistant = {
        conversations: (signal?: AbortSignal): Promise<{ conversations: AssistantConversation[] }> =>
            this.request('GET', '/assistant/conversations', { signal }),

        send: (input: AssistantSendInput, signal?: AbortSignal): Promise<AssistantThread> =>
            this.request('POST', '/assistant/send', { body: input, signal }),

        messages: (conversationId: string, signal?: AbortSignal): Promise<AssistantThread> =>
            this.request('GET', '/assistant/messages', { query: { conversationId }, signal }),

        search: (query: string, limit?: number, signal?: AbortSignal): Promise<{ hits: AssistantSearchHit[] }> =>
            this.request('GET', '/assistant/search', { query: { query, limit }, signal }),

        branch: (messageId: string, title?: string, signal?: AbortSignal): Promise<AssistantThread> =>
            this.request('POST', '/assistant/branch', { body: { messageId, title }, signal }),

        exportShare: (conversationId: string, includeToolCalls = false, signal?: AbortSignal): Promise<AssistantExportShare> =>
            this.request('GET', '/assistant/export-share', { query: { conversationId, includeToolCalls }, signal }),
    };

    /** Live job events over SSE, with reconnect, `Last-Event-ID` resumption and abort. */
    subscribeJobEvents(
        jobId: string,
        options: Omit<JobEventSubscribeOptions, 'headers' | 'fetch' | 'credentials'> & {
            headers?: Record<string, string>;
            fetch?: FetchLike;
            credentials?: CredentialsMode;
        },
    ): Promise<void> {
        return subscribe(this.baseUrl, jobId, {
            ...options,
            headers: { ...this.commonHeaders(), ...options.headers },
            fetch: options.fetch ?? this.fetchImpl,
            credentials: options.credentials ?? this.credentials,
        });
    }
}

export function createAgentSdk(options: AgentSdkOptions = {}): AgentSdk {
    return new AgentSdk(options);
}

export type { AgentJobEvent, AssistantMessage };
