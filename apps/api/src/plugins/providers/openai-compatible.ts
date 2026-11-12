import {
    SDK_VERSION,
    defineAgentProvider,
    parseManifest,
    type AgentProviderPlugin,
    type ConfigField,
    type ModelInfo,
    type PluginContext,
    type ProviderCheck,
} from '@agent-platform/plugin-sdk';

/** AHP protected-resource id the native agent advertises; the API key travels over `authenticate`, not the environment. */
export const MODEL_API_RESOURCE = 'urn:agent-platform:model-api';

const MODELS_TIMEOUT_MS = 8_000;

export interface OpenAiCompatibleOptions {
    id: string;
    name: string;
    description: string;
    homepage?: string;
    version?: string;
    defaultBaseUrl?: string;
    /** Legacy env var that backs the API key when nothing is configured in the dashboard. */
    keyEnv?: string;
    baseUrlEnv?: string;
    /** What to do when the service runs on this machine (not in Docker), shown when 127.0.0.1 cannot work. */
    machineHint?: string;
}

/** `localhost`, `127.x`, `::1`: an address that means "this very machine", whichever machine reads it. */
export function isLoopback(url: string): boolean {
    try {
        const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
        return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host);
    } catch {
        return false;
    }
}

function trimBase(url: string): string {
    return url.replace(/\/+$/, '');
}

/** Why a request to the API failed, in terms an operator can act on. */
export type FailureKind = 'dns' | 'refused' | 'timeout' | 'unreachable' | 'other';

export function classifyFailure(error: unknown): { kind: FailureKind; message: string } {
    const candidate = error as { message?: string; name?: string; cause?: { code?: string; message?: string } } | undefined;
    const message = candidate?.message ?? '';
    const code = candidate?.cause?.code ?? '';
    if (candidate?.name === 'TimeoutError' || /timed out|timeout|aborted/i.test(message)) return { kind: 'timeout', message };
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { kind: 'dns', message };
    if (code === 'ECONNREFUSED' || /ECONNREFUSED/.test(message)) return { kind: 'refused', message };
    if (/fetch failed|ECONN|ENOTFOUND|socket hang up|EAI_AGAIN/i.test(`${message} ${code}`)) return { kind: 'unreachable', message };
    return { kind: 'other', message: message || 'Unreachable' };
}


/** The model settings the operator chose, as worker environment variables; one that is not set is not sent. */
export function modelEnv(ctx: Pick<PluginContext, 'config'>): Record<string, string> {
    const c = ctx.config;
    const out: Record<string, string> = {};
    if (typeof c.requestTimeoutSeconds === 'number') out.AGENT_REQUEST_TIMEOUT_SECONDS = String(c.requestTimeoutSeconds);
    if (typeof c.maxRetries === 'number') out.AGENT_MODEL_RETRIES = String(c.maxRetries);
    if (typeof c.temperature === 'number') out.AGENT_TEMPERATURE = String(c.temperature);
    if (typeof c.maxOutputTokens === 'number') out.AGENT_MAX_OUTPUT_TOKENS = String(c.maxOutputTokens);
    if (typeof c.reasoningEffort === 'string' && c.reasoningEffort !== 'default') out.AGENT_REASONING_EFFORT = c.reasoningEffort;
    return out;
}

/**
 * A provider for any OpenAI-compatible endpoint (`/v1/models`, `/v1/chat/completions`): 9router, LiteLLM, vLLM,
 * Ollama, OpenRouter... The platform's own agent loop runs in the worker and talks to it, so no vendor agent is needed.
 */
export function createOpenAiCompatibleProvider(options: OpenAiCompatibleOptions): AgentProviderPlugin {
    const config: ConfigField[] = [
        {
            type: 'url',
            group: 'Connection',
            key: 'baseUrl',
            label: 'API address',
            help: 'The OpenAI-compatible base URL the platform calls, e.g. http://9router:20128/v1',
            required: true,
            ...(options.defaultBaseUrl ? { default: options.defaultBaseUrl } : {}),
            ...(options.baseUrlEnv ? { env: options.baseUrlEnv } : {}),
        },
        {
            type: 'url',
            group: 'Connection',
            key: 'workerBaseUrl',
            label: 'Address as seen from workers',
            help: `Only when workers reach the API under a different name than the platform does. Leave empty otherwise.${options.machineHint ? ` ${options.machineHint}` : ''}`,
        },
        {
            type: 'secret',
            group: 'Connection',
            key: 'apiKey',
            label: 'API key',
            help: 'Sent to the worker over the agent protocol at job start; never stored in its environment or logs.',
            ...(options.keyEnv ? { env: options.keyEnv } : {}),
        },
        {
            type: 'select',
            group: 'Behaviour',
            key: 'reflection',
            label: 'Reflection',
            help: 'How much of the agent’s thinking to record in the session. “Auto” asks a small model to pick per job.',
            default: 'auto',
            env: 'AGENT_REFLECTION',
            options: [
                { value: 'auto', label: 'Auto · a small model decides (recommended)' },
                { value: 'brief', label: 'Brief · a one-line thought per step' },
                { value: 'full', label: 'Full · all recorded reasoning' },
                { value: 'off', label: 'Off · answer only' },
            ],
        },
        {
            type: 'text',
            group: 'Model',
            key: 'defaultModel',
            label: 'Default model',
            help: 'Used when a repository policy does not pick one. A model or combo id from the API.',
            maxLength: 120,
            pattern: '[A-Za-z0-9][A-Za-z0-9._:/@+ -]*',
            patternHint: 'Letters, digits and . _ : / @ + - only',
        },
        {
            type: 'select',
            group: 'Model',
            key: 'reasoningEffort',
            label: 'Reasoning effort',
            help: 'Sent to models that support it. “Provider default” sends nothing.',
            default: 'default',
            options: [
                { value: 'default', label: 'Provider default' },
                { value: 'low', label: 'Low · faster, cheaper' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High · slower, more careful' },
            ],
        },
        {
            type: 'number',
            group: 'Model',
            key: 'temperature',
            label: 'Temperature',
            help: 'Lower is more deterministic. Leave empty to use the provider default.',
            min: 0,
            max: 2,
            step: 0.1,
            integer: false,
        },
        {
            type: 'number',
            group: 'Model',
            key: 'maxOutputTokens',
            label: 'Most tokens per answer',
            help: 'Caps one model reply. Leave empty to use the provider default.',
            min: 256,
            max: 200000,
            step: 256,
            unit: 'tokens',
        },
        {
            type: 'number',
            group: 'Reliability',
            key: 'requestTimeoutSeconds',
            label: 'Time allowed per model call',
            help: 'A call that takes longer is cancelled and retried.',
            default: 180,
            min: 10,
            max: 900,
            step: 10,
            unit: 'seconds',
        },
        {
            type: 'number',
            group: 'Reliability',
            key: 'maxRetries',
            label: 'Retries after a failed call',
            help: 'Only network failures and transient errors (429, 5xx) are retried, with growing pauses.',
            default: 3,
            min: 0,
            max: 6,
            unit: 'retries',
        },
    ];

    const manifest = parseManifest({
        id: options.id,
        kind: 'agent-provider',
        name: options.name,
        description: options.description,
        version: options.version ?? '1.0.0',
        sdk: SDK_VERSION,
        homepage: options.homepage,
        config,
    });

    const baseUrlOf = (ctx: PluginContext): string | null => {
        const value = ctx.config.baseUrl;
        return typeof value === 'string' && value ? trimBase(value) : null;
    };

    async function listModels(ctx: PluginContext): Promise<ModelInfo[]> {
        const base = baseUrlOf(ctx);
        if (!base) throw new Error('No API address configured');
        const key = ctx.secret('apiKey');
        const response = await ctx.fetch(`${base}/models`, {
            headers: { accept: 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
            signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
        });
        if (response.status === 401 || response.status === 403) throw new Error(`The API refused the key (${response.status}). Create a key in ${options.name} and paste it as the API key; it is sent as "Authorization: Bearer <key>".`);
        if (!response.ok) throw new Error(`The API answered ${response.status}`);
        const body = (await response.json()) as { data?: Array<{ id?: unknown }> };
        const ids = (body.data ?? []).map((entry) => entry.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
        return [...new Set(ids)].sort().map((id) => ({ id, label: id }));
    }

    return defineAgentProvider({
        manifest,

        async check(ctx): Promise<ProviderCheck> {
            try {
                const models = await listModels(ctx);
                if (!models.length) return { ready: false, detail: 'Connected, but the API lists no models', models };
                return { ready: true, detail: `${models.length} model${models.length === 1 ? '' : 's'} available`, models };
            } catch (error) {
                const failure = classifyFailure(error);
                const base = baseUrlOf(ctx);
                const hint = options.machineHint ? ` ${options.machineHint}` : '';
                const at = base ? ` (${base})` : '';
                if (failure.kind === 'dns' && base) {
                    // The commonest first-run error: the default address names a container that does not exist here.
                    return { ready: false, detail: `The host name in ${base} does not resolve from the platform, so nothing was reached.${hint || ' Use the name of the service or container the API runs in, on the same Docker network.'}` };
                }
                if (failure.kind === 'refused' && base) {
                    return { ready: false, detail: `Nothing is listening at ${base}: the address resolved but refused the connection. Is the service started, and bound to 0.0.0.0 rather than 127.0.0.1?${hint}` };
                }
                if (failure.kind === 'timeout' && base) {
                    return { ready: false, detail: `The API at ${base} did not answer within ${MODELS_TIMEOUT_MS / 1000}s.${hint}` };
                }
                if (failure.kind !== 'other' && base && isLoopback(base)) {
                    // The commonest cause by far: the platform runs in a container, where 127.0.0.1 is the container itself.
                    return { ready: false, detail: `Cannot reach ${base}. If the platform runs in Docker, that address is the container itself, not your machine. ${options.machineHint ?? 'Use the name of the service or container the API runs in, on the same Docker network.'}` };
                }
                if (failure.kind !== 'other') return { ready: false, detail: `Cannot reach the API address${at}.${hint}` };
                return { ready: false, detail: failure.message };
            }
        },

        async models(ctx) {
            return await listModels(ctx);
        },

        async prepare(ctx, input) {
            const base = baseUrlOf(ctx);
            if (!base) throw new Error(`${options.name} has no API address configured`);
            const configured = ctx.config.defaultModel;
            const model = input.model || (typeof configured === 'string' && configured ? configured : '');
            if (!model) throw new Error(`${options.name}: pick a model in the repository policy or set a default model`);
            const workerBase = typeof ctx.config.workerBaseUrl === 'string' && ctx.config.workerBaseUrl ? trimBase(ctx.config.workerBaseUrl) : base;
            // Fail now, with the fix, instead of a worker that starts, cannot reach the model and times out.
            if (isLoopback(workerBase)) {
                throw new Error(`${options.name}: workers run in their own containers, where ${new URL(workerBase).hostname} is the worker itself, so they can never reach ${workerBase}. Set “Address as seen from workers” to an address a container can reach. ${options.machineHint ?? 'Use the name of the service or container the API runs in, on the same Docker network.'}`);
            }
            const key = ctx.secret('apiKey');
            return {
                runtime: 'native-agent',
                hostProvider: 'native',
                env: {
                    AGENT_MODEL: model,
                    AGENT_MODEL_BASE_URL: workerBase,
                    AGENT_REFLECTION: String(ctx.config.reflection ?? 'auto'),
                    ...modelEnv(ctx),
                },
                ...(key ? { credentials: { [MODEL_API_RESOURCE]: key } } : {}),
                model,
            };
        },
    });
}
