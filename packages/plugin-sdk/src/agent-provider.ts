import type { PluginContext } from './context';
import type { FieldOptionsResult } from './config';
import type { PluginManifest } from './manifest';

export interface ModelInfo {
    id: string;
    label: string;
    /** What the provider really knows about the model. Leave a fact out when it is not known: never guess. */
    reasoning?: boolean;
    reasoningEfforts?: string[];
    contextWindow?: number;
    tools?: boolean;
    vision?: boolean;
    description?: string;
    /** A heading the model picker lists it under (who serves or owns it). */
    group?: string;
}

/** Which agent runtime inside the worker serves the job. */
export type AgentRuntimeKind =
    /** The VS Code agent host (`code agent host`): Copilot CLI, Claude, Codex. */
    | 'vscode-host'
    /** The platform's own agent loop, driving any OpenAI-compatible endpoint. */
    | 'native-agent';

export interface ProviderCheck {
    ready: boolean;
    detail?: string;
    models?: ModelInfo[];
}

export interface PrepareInput {
    jobId: string;
    repositoryFullName: string;
    /** Model chosen in the repository policy (a value returned by `models`). */
    model?: string | null;
}

/** Everything the platform needs to run one job with this provider. */
export interface ProviderLaunch {
    runtime: AgentRuntimeKind;
    /** Provider id requested in the AHP `createSession` (as advertised by the runtime). */
    hostProvider: string;
    /** Environment for the worker. Model-access credentials only: never GitHub write credentials. */
    env: Record<string, string>;
    /** AHP `authenticate` credentials by protected-resource id (controller-held, never in the worker env). */
    credentials?: Record<string, string>;
    /** Extra values for the AHP `createSession` config. */
    sessionConfig?: Record<string, unknown>;
    /** Model actually used (resolved from the policy or the provider default). */
    model?: string;
}

/** One message of a direct conversation with a model (the controller talks to it, no worker involved). */
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    /** Assistant messages: the tool calls the model asked for. */
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    /** Tool messages: which call this answers. */
    toolCallId?: string;
}

/** A tool the model may call in a direct conversation (JSON Schema parameters). */
export interface ChatTool {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export interface ChatInput {
    model?: string | null;
    messages: ChatMessage[];
    tools?: ChatTool[];
    /** Aborts the call. */
    signal?: AbortSignal;
}

export interface ChatResult {
    message: ChatMessage;
    model?: string;
    usage?: { inputTokens?: number; outputTokens?: number };
}

/**
 * An AI provider. It tells the platform how to reach a model (and which runtime drives it). A provider with
 * the `native-agent` runtime needs no agent-specific code: the worker's built-in loop does the work.
 */
export interface AgentProviderPlugin {
    readonly manifest: PluginManifest;
    /** Test the connection and credentials; may list models. Must not throw: report `ready: false`. */
    check(ctx: PluginContext): Promise<ProviderCheck>;
    /** Models selectable in a repository policy. */
    models(ctx: PluginContext): Promise<ModelInfo[]>;
    /** Optional: values for a setting with dynamic options. Absent: the dashboard offers `models` for the provider's model settings. */
    fieldOptions?(ctx: PluginContext, key: string, query?: string): Promise<FieldOptionsResult>;
    prepare(ctx: PluginContext, input: PrepareInput): Promise<ProviderLaunch>;
    /**
     * Optional: answer one turn of a direct conversation, with tools, from the controller itself. Providers that only run a
     * vendor agent inside a worker leave it out; the dashboard assistant needs a provider that has it.
     */
    chat?(ctx: PluginContext, input: ChatInput): Promise<ChatResult>;
}
