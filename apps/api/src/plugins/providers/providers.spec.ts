import { describe, expect, it, vi } from 'vitest';
import type { PluginContext } from '@agent-platform/plugin-sdk';
import { MODEL_API_RESOURCE, createOpenAiCompatibleProvider, isLoopback } from './openai-compatible';
import { nineRouterProvider, openAiCompatibleProvider } from './providers.module';
import { claudeCodeProvider, codexCliProvider, copilotCliProvider, providerPluginId } from './vscode-host';

function ctx(config: Record<string, string | number | boolean | string[] | undefined>, secrets: Record<string, string> = {}, fetchImpl?: typeof fetch): PluginContext {
    return {
        pluginId: 'test',
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        config,
        secret: (key: string) => secrets[key],
        store: {} as never,
        urls: { api: '', web: '', publicApi: '' },
        fetch: fetchImpl ?? (vi.fn() as never),
        notify() {},
    };
}

const modelsResponse = (ids: string[], status = 200) =>
    vi.fn(async () => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status })) as unknown as typeof fetch;

describe('9router provider', () => {
    it('is a valid plugin with a digit-leading id', () => {
        expect(nineRouterProvider.manifest.id).toBe('9router');
        expect(nineRouterProvider.manifest.kind).toBe('agent-provider');
    });

    it('lists models (sorted, unique) and sends the key', async () => {
        const fetchImpl = modelsResponse(['b-combo', 'a-combo', 'b-combo']);
        const c = ctx({ baseUrl: 'http://router:20128/v1/' }, { apiKey: 'sk-1' }, fetchImpl);
        expect((await nineRouterProvider.models(c)).map((m) => m.id)).toEqual(['a-combo', 'b-combo']);
        const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(url).toBe('http://router:20128/v1/models');
        expect((init as RequestInit).headers).toMatchObject({ authorization: 'Bearer sk-1' });
    });

    it('works without a key (a router without REQUIRE_API_KEY)', async () => {
        const fetchImpl = modelsResponse(['m']);
        await nineRouterProvider.models(ctx({ baseUrl: 'http://router/v1' }, {}, fetchImpl));
        const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
        expect((init as RequestInit).headers).not.toHaveProperty('authorization');
    });

    it('check: ready with models, and honest reasons when not', async () => {
        expect(await nineRouterProvider.check(ctx({ baseUrl: 'http://r/v1' }, {}, modelsResponse(['m'])))).toMatchObject({ ready: true, models: [{ id: 'm' }] });
        expect(await nineRouterProvider.check(ctx({ baseUrl: 'http://r/v1' }, {}, modelsResponse([], 401)))).toMatchObject({ ready: false, detail: expect.stringContaining('refused the key') });
        expect(await nineRouterProvider.check(ctx({ baseUrl: 'http://r/v1' }, {}, modelsResponse([])))).toMatchObject({ ready: false, detail: expect.stringContaining('no models') });
        expect(await nineRouterProvider.check(ctx({}))).toMatchObject({ ready: false });
        const down = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
        expect(await nineRouterProvider.check(ctx({ baseUrl: 'http://r/v1' }, {}, down))).toMatchObject({ ready: false, detail: expect.stringContaining('Cannot reach the API address') });
    });

    it('prepare: native agent, key over authenticate and never in the environment', async () => {
        const launch = await nineRouterProvider.prepare(ctx({ baseUrl: 'http://router:20128/v1/' }, { apiKey: 'sk-secret' }), { jobId: 'j', repositoryFullName: 'a/b', model: 'my-combo' });
        expect(launch).toMatchObject({ runtime: 'native-agent', hostProvider: 'native', model: 'my-combo', credentials: { [MODEL_API_RESOURCE]: 'sk-secret' } });
        expect(launch.env).toEqual({ AGENT_MODEL: 'my-combo', AGENT_MODEL_BASE_URL: 'http://router:20128/v1', AGENT_REFLECTION: 'auto' });
        expect(JSON.stringify(launch.env)).not.toContain('sk-secret');
    });

    it('prepare: the worker address override and the default model', async () => {
        const launch = await nineRouterProvider.prepare(ctx({ baseUrl: 'http://localhost:20128/v1', workerBaseUrl: 'http://host.docker.internal:20128/v1', defaultModel: 'fast' }), { jobId: 'j', repositoryFullName: 'a/b' });
        expect(launch.env).toEqual({ AGENT_MODEL: 'fast', AGENT_MODEL_BASE_URL: 'http://host.docker.internal:20128/v1', AGENT_REFLECTION: 'auto' });
        expect(launch.credentials).toBeUndefined();
    });

    it('prepare sends the reflection setting, so the session can show as much thinking as asked', async () => {
        const quiet = await nineRouterProvider.prepare(ctx({ baseUrl: 'http://r/v1', reflection: 'off' }), { jobId: 'j', repositoryFullName: 'a/b', model: 'm' });
        expect(quiet.env).toMatchObject({ AGENT_REFLECTION: 'off' });
        const full = await nineRouterProvider.prepare(ctx({ baseUrl: 'http://r/v1', reflection: 'full' }), { jobId: 'j', repositoryFullName: 'a/b', model: 'm' });
        expect(full.env).toMatchObject({ AGENT_REFLECTION: 'full' });
    });

    it('prepare sends the model settings that are set, and nothing for the ones that are not', async () => {
        const base = { baseUrl: 'http://r/v1' };
        const set = await nineRouterProvider.prepare(ctx({ ...base, requestTimeoutSeconds: 90, maxRetries: 0, temperature: 0.2, maxOutputTokens: 2048, reasoningEffort: 'high' }), { jobId: 'j', repositoryFullName: 'a/b', model: 'm' });
        expect(set.env).toMatchObject({ AGENT_REQUEST_TIMEOUT_SECONDS: '90', AGENT_MODEL_RETRIES: '0', AGENT_TEMPERATURE: '0.2', AGENT_MAX_OUTPUT_TOKENS: '2048', AGENT_REASONING_EFFORT: 'high' });
        const none = await nineRouterProvider.prepare(ctx({ ...base, reasoningEffort: 'default' }), { jobId: 'j', repositoryFullName: 'a/b', model: 'm' });
        for (const key of ['AGENT_TEMPERATURE', 'AGENT_MAX_OUTPUT_TOKENS', 'AGENT_REASONING_EFFORT', 'AGENT_REQUEST_TIMEOUT_SECONDS']) expect(none.env).not.toHaveProperty(key);
    });

    it('prepare refuses to start without a model or an address', async () => {
        await expect(nineRouterProvider.prepare(ctx({ baseUrl: 'http://r/v1' }), { jobId: 'j', repositoryFullName: 'a/b' })).rejects.toThrow('pick a model');
        await expect(nineRouterProvider.prepare(ctx({}), { jobId: 'j', repositoryFullName: 'a/b', model: 'm' })).rejects.toThrow('no API address');
    });
});

describe('createOpenAiCompatibleProvider', () => {
    it('shares the behaviour under another identity', async () => {
        expect(openAiCompatibleProvider.manifest.id).toBe('openai-compatible');
        const custom = createOpenAiCompatibleProvider({ id: 'litellm', name: 'LiteLLM', description: 'x' });
        expect(custom.manifest.config.map((field) => field.key)).toEqual(['baseUrl', 'workerBaseUrl', 'apiKey', 'reflection', 'defaultModel', 'reasoningEffort', 'temperature', 'maxOutputTokens', 'requestTimeoutSeconds', 'maxRetries']);
        expect(custom.manifest.config.find((field) => field.key === 'apiKey')?.type).toBe('secret');
    });
});

describe('VS Code host providers', () => {
    it('Copilot hands its token over AHP authenticate', async () => {
        const launch = await copilotCliProvider.prepare(ctx({}, { githubToken: 'ghp_x' }), { jobId: 'j', repositoryFullName: 'a/b' });
        expect(launch).toMatchObject({ runtime: 'vscode-host', hostProvider: 'copilotcli', credentials: { 'https://api.github.com': 'ghp_x' }, env: {} });
    });
    it('Claude and Codex use their model key in the worker environment', async () => {
        expect((await claudeCodeProvider.prepare(ctx({}, { apiKey: 'a' }), { jobId: 'j', repositoryFullName: 'a/b' })).env).toEqual({ ANTHROPIC_API_KEY: 'a' });
        expect((await codexCliProvider.prepare(ctx({}, { apiKey: 'o' }), { jobId: 'j', repositoryFullName: 'a/b' })).env).toEqual({ OPENAI_API_KEY: 'o' });
    });
    it('readiness says what is missing', async () => {
        expect(await copilotCliProvider.check(ctx({}))).toMatchObject({ ready: false });
        expect(await copilotCliProvider.check(ctx({}, { githubToken: 't' }))).toMatchObject({ ready: true });
    });
    it('legacy stored provider ids keep working', () => {
        expect(providerPluginId('copilot')).toBe('copilot-cli');
        expect(providerPluginId('copilotcli')).toBe('copilot-cli');
        expect(providerPluginId('claude')).toBe('claude-code');
        expect(providerPluginId('codex')).toBe('codex-cli');
        expect(providerPluginId('9router')).toBe('9router');
    });
});

describe('a model API on this machine (the 127.0.0.1 trap inside Docker)', () => {
    const down = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;

    it('recognises addresses that mean "this very machine"', () => {
        for (const url of ['http://127.0.0.1:20128/v1', 'http://localhost:20128/v1', 'http://127.1.2.3/v1', 'http://[::1]:20128/v1', 'http://x.localhost/v1']) expect(isLoopback(url), url).toBe(true);
        for (const url of ['http://9router:20128/v1', 'http://host.docker.internal:20128/v1', 'https://api.example.com/v1', 'http://10.0.0.5/v1', 'not a url']) expect(isLoopback(url), url).toBe(false);
    });

    it('9router: an unreachable 127.0.0.1 is explained, with the exact fix', async () => {
        const result = await nineRouterProvider.check(ctx({ baseUrl: 'http://127.0.0.1:20128/v1' }, {}, down));
        expect(result.ready).toBe(false);
        expect(result.detail).toContain('Cannot reach http://127.0.0.1:20128/v1');
        expect(result.detail).toContain('the container itself');
        expect(result.detail).toContain('http://host.docker.internal:20128/v1');
        expect(result.detail).toContain('0.0.0.0');
    });

    it('names the actual problem: unknown host, refused port, timeout', async () => {
        const failing = (cause: { code?: string }, message = 'fetch failed') => vi.fn(async () => { throw Object.assign(new TypeError(message), { cause }); }) as unknown as typeof fetch;
        expect((await nineRouterProvider.check(ctx({ baseUrl: 'http://9router:20128/v1' }, {}, failing({ code: 'ENOTFOUND' })))).detail).toContain('does not resolve');
        expect((await nineRouterProvider.check(ctx({ baseUrl: 'http://host.docker.internal:20128/v1' }, {}, failing({ code: 'ECONNREFUSED' })))).detail).toContain('Nothing is listening');
        expect((await nineRouterProvider.check(ctx({ baseUrl: 'http://host.docker.internal:20128/v1' }, {}, failing({}, 'The operation was aborted due to timeout')))).detail).toContain('did not answer');
    });

    it('a generic OpenAI-compatible API gets the general advice, and other failures keep their plain message', async () => {        const result = await openAiCompatibleProvider.check(ctx({ baseUrl: 'http://localhost:11434/v1' }, {}, down));
        expect(result.detail).toContain('the container itself');
        expect(result.detail).toContain('name of the service or container');
        expect(result.detail).not.toContain('host.docker.internal');
        // A refused key on a loopback address is not a connectivity problem.
        expect(await nineRouterProvider.check(ctx({ baseUrl: 'http://127.0.0.1:20128/v1' }, {}, modelsResponse([], 401)))).toMatchObject({ detail: expect.stringContaining('refused the key') });
    });

    it('a job is refused up front when workers could only reach a loopback address', async () => {
        const base = { baseUrl: 'http://127.0.0.1:20128/v1', defaultModel: 'fast' };
        await expect(nineRouterProvider.prepare(ctx(base), { jobId: 'j', repositoryFullName: 'a/b' })).rejects.toThrow(/workers run in their own containers.*never reach http:\/\/127\.0\.0\.1:20128\/v1.*host\.docker\.internal/s);
        // The API may use a loopback address while workers are given one a container can reach.
        const launch = await nineRouterProvider.prepare(ctx({ ...base, workerBaseUrl: 'http://host.docker.internal:20128/v1' }), { jobId: 'j', repositoryFullName: 'a/b' });
        expect(launch.env.AGENT_MODEL_BASE_URL).toBe('http://host.docker.internal:20128/v1');
        // A worker address that is itself a loopback is just as wrong.
        await expect(nineRouterProvider.prepare(ctx({ ...base, workerBaseUrl: 'http://localhost:20128/v1' }), { jobId: 'j', repositoryFullName: 'a/b' })).rejects.toThrow('Address as seen from workers');
    });
});
