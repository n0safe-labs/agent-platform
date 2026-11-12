import type { PluginContext } from './context';
import type { PluginManifest } from './manifest';

export interface ModelInfo {
    id: string;
    label: string;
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
    prepare(ctx: PluginContext, input: PrepareInput): Promise<ProviderLaunch>;
}
