import {
    SDK_VERSION,
    defineAgentProvider,
    parseManifest,
    type AgentProviderPlugin,
    type ChatInput,
    type ChatMessage,
    type ChatResult,
    type ConfigField,
    type ModelInfo,
    type PluginContext,
    type ProviderCheck,
} from '@agent-platform/plugin-sdk';

/** AHP protected-resource id the native agent advertises; the API key travels over `authenticate`, not the environment. */
export const MODEL_API_RESOURCE = 'urn:agent-platform:model-api';

const MODELS_TIMEOUT_MS = 8_000;
const CHAT_TIMEOUT_MS = 60_000;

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


/** One message in the OpenAI wire shape (tool call arguments are JSON strings). */
export function toWireMessage(message: ChatMessage): Record<string, unknown> {
    if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.content };
    if (message.role === 'assistant' && message.toolCalls?.length) {
        return {
            role: 'assistant',
            content: message.content || null,
            tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
        };
    }
    return { role: message.role, content: message.content };
}

/** The request body of one chat turn. Settings the operator did not set are not sent. */
export function buildChatBody(config: PluginContext['config'], model: string, input: Pick<ChatInput, 'messages' | 'tools'>): Record<string, unknown> {
    const body: Record<string, unknown> = { model, stream: false, messages: input.messages.map(toWireMessage) };
    if (input.tools?.length) {
        body.tools = input.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
        body.tool_choice = 'auto';
    }
    if (typeof config.temperature === 'number') body.temperature = config.temperature;
    if (typeof config.maxOutputTokens === 'number') body.max_tokens = config.maxOutputTokens;
    if (typeof config.reasoningEffort === 'string' && config.reasoningEffort !== 'default') body.reasoning_effort = config.reasoningEffort;
    return body;
}

/** The model's answer as a `ChatResult`; throws a readable error when the body is not a chat completion. */
export function parseChatResponse(body: unknown): ChatResult {
    const data = body as {
        model?: unknown;
        choices?: Array<{ message?: { content?: unknown; tool_calls?: Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }> } }>;
        usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    } | null;
    const message = data?.choices?.[0]?.message;
    if (!message) throw new Error('The API answered without a message');
    let content = '';
    if (typeof message.content === 'string') content = message.content;
    else if (Array.isArray(message.content)) content = (message.content as Array<{ text?: unknown }>).map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
    const toolCalls = (message.tool_calls ?? [])
        .filter((call) => typeof call?.function?.name === 'string' && call.function.name)
        .map((call, index) => ({
            id: typeof call.id === 'string' && call.id ? call.id : `call_${index}`,
            name: String(call.function?.name),
            arguments: typeof call.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function?.arguments ?? {}),
        }));
    const result: ChatResult = { message: { role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) } };
    if (typeof data?.model === 'string') result.model = data.model;
    const input = data?.usage?.prompt_tokens;
    const output = data?.usage?.completion_tokens;
    if (typeof input === 'number' || typeof output === 'number') result.usage = { ...(typeof input === 'number' ? { inputTokens: input } : {}), ...(typeof output === 'number' ? { outputTokens: output } : {}) };
    return result;
}

const positive = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined);
const text = (value: unknown, max: number): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);

/**
 * `/v1/models` as models, sorted and unique. Only what the answer really says is kept: plain OpenAI-style servers give an id
 * and `owned_by`; gateways such as OpenRouter or LiteLLM add a context length, modalities and supported parameters. A fact
 * the answer does not carry stays unknown (absent), never guessed from the model's name.
 */
export function parseModelList(body: unknown): ModelInfo[] {
    const data = (body as { data?: unknown } | null)?.data;
    const found = new Map<string, ModelInfo>();
    for (const entry of Array.isArray(data) ? (data as Array<Record<string, unknown>>) : []) {
        const id = entry?.id;
        if (typeof id !== 'string' || !id || found.has(id)) continue;
        const info: ModelInfo = { id, label: text(entry.name, 120) ?? id };
        const contextWindow = positive(entry.context_length) ?? positive(entry.context_window) ?? positive(entry.max_context_length) ?? positive(entry.max_input_tokens);
        if (contextWindow) info.contextWindow = contextWindow;
        const description = text(entry.description, 300);
        if (description) info.description = description;
        const owner = text(entry.owned_by, 60);
        if (owner) info.group = owner;
        const parameters = entry.supported_parameters;
        if (Array.isArray(parameters)) {
            info.tools = parameters.includes('tools');
            info.reasoning = parameters.includes('reasoning') || parameters.includes('include_reasoning') || parameters.includes('reasoning_effort');
        }
        const modalities = (entry.architecture as { input_modalities?: unknown } | undefined)?.input_modalities;
        if (Array.isArray(modalities)) info.vision = modalities.includes('image');
        found.set(id, info);
    }
    return [...found.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** What went wrong with a chat call, without the key and without a stack. */
function chatFailure(error: unknown, base: string, name: string): Error {
    const failure = classifyFailure(error);
    if (failure.kind === 'timeout') return new Error(`${name} did not answer in time (${base}).`);
    if (failure.kind === 'dns') return new Error(`The host name in ${base} does not resolve from the platform.`);
    if (failure.kind === 'refused') return new Error(`Nothing is listening at ${base}.`);
    if (failure.kind === 'unreachable') return new Error(`Cannot reach ${name} at ${base}.`);
    return new Error(failure.message.slice(0, 300));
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
            help: 'Used when a repository policy does not pick one. Pick one the API lists, or type a model or combo id it does not list.',
            // The gateway lists its models; combos and aliases are not always in that list, so any valid id stays allowed.
            options: { from: 'dynamic', search: true, allowCustom: true },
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
            needs: { field: 'defaultModel', capability: 'reasoning' },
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
        return parseModelList(await response.json());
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

        async chat(ctx, input): Promise<ChatResult> {
            const base = baseUrlOf(ctx);
            if (!base) throw new Error(`${options.name} has no API address configured`);
            const configured = ctx.config.defaultModel;
            const model = input.model || (typeof configured === 'string' && configured ? configured : '');
            if (!model) throw new Error(`${options.name}: no model chosen. Set a default model on the provider or AGENT_ASSISTANT_MODEL`);
            const key = ctx.secret('apiKey');
            const timeout = AbortSignal.timeout(CHAT_TIMEOUT_MS);
            const signal = input.signal ? AbortSignal.any([timeout, input.signal]) : timeout;
            let response: Response;
            try {
                response = await ctx.fetch(`${base}/chat/completions`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', accept: 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
                    body: JSON.stringify(buildChatBody(ctx.config, model, input)),
                    signal,
                });
            } catch (error) {
                throw chatFailure(error, base, options.name);
            }
            if (response.status === 401 || response.status === 403) throw new Error(`${options.name} refused the API key (${response.status}).`);
            if (!response.ok) {
                let detail = '';
                try {
                    const text = await response.text();
                    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string };
                    const raw = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message;
                    detail = typeof raw === 'string' ? raw : text;
                } catch {
                    // The body was not JSON: the status says enough.
                }
                const clean = key ? detail.split(key).join('***') : detail;
                throw new Error(`${options.name} answered ${response.status}${clean ? `: ${clean.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
            }
            let body: unknown;
            try {
                body = await response.json();
            } catch {
                throw new Error(`${options.name} answered with something that is not JSON`);
            }
            const result = parseChatResponse(body);
            return { ...result, model: result.model ?? model };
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
