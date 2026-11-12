import { SDK_VERSION, defineAgentProvider, parseManifest, type AgentProviderPlugin, type ConfigField, type ModelInfo } from '@agent-platform/plugin-sdk';

interface HostProviderOptions {
    id: string;
    name: string;
    description: string;
    homepage?: string;
    /** Provider id the VS Code agent host registers (`copilotcli`, `claude`, `codex`). */
    hostProvider: string;
    /** Ids this provider used to be stored under, so old policies keep resolving. */
    aliases?: string[];
    secret: { key: string; label: string; help: string; env: string };
    /** `credentials`: sent over AHP `authenticate` for this protected resource; `env`: model key in the worker environment. */
    delivery: { kind: 'authenticate'; resource: string } | { kind: 'env'; name: string };
    models: ModelInfo[];
}

/**
 * Wraps one of the vendor agents shipped inside the VS Code agent host. The host does the work; the plugin only
 * knows which credential it needs and how to hand it over.
 */
function hostProvider(options: HostProviderOptions): AgentProviderPlugin {
    const config: ConfigField[] = [
        { type: 'secret', key: options.secret.key, label: options.secret.label, help: options.secret.help, env: options.secret.env },
    ];
    const manifest = parseManifest({
        id: options.id,
        kind: 'agent-provider',
        name: options.name,
        description: options.description,
        version: '1.0.0',
        sdk: SDK_VERSION,
        homepage: options.homepage,
        ...(options.aliases?.length ? { aliases: options.aliases } : {}),
        config,
    });

    return defineAgentProvider({
        manifest,
        async check(ctx) {
            const present = Boolean(ctx.secret(options.secret.key));
            // Whether the host accepts the credential is only knowable in a live session, which reports a precise failure.
            return present
                ? { ready: true, detail: 'Credential configured (validated when a job starts)', models: options.models }
                : { ready: false, detail: `Add ${options.secret.label.toLowerCase()} to use ${options.name}` };
        },
        async models() {
            return options.models;
        },
        async prepare(ctx, input) {
            const secret = ctx.secret(options.secret.key);
            return {
                runtime: 'vscode-host',
                hostProvider: options.hostProvider,
                env: options.delivery.kind === 'env' && secret ? { [options.delivery.name]: secret } : {},
                ...(options.delivery.kind === 'authenticate' && secret ? { credentials: { [options.delivery.resource]: secret } } : {}),
                ...(input.model ? { model: input.model } : {}),
            };
        },
    });
}

export const copilotCliProvider = hostProvider({
    id: 'copilot-cli',
    name: 'GitHub Copilot',
    description: 'GitHub Copilot CLI inside the VS Code agent host. Needs a GitHub token with Copilot access.',
    homepage: 'https://github.com/features/copilot',
    hostProvider: 'copilotcli',
    // The host calls it `copilotcli`, and early policies stored the bare `copilot`.
    aliases: ['copilot', 'copilotcli'],
    secret: { key: 'githubToken', label: 'GitHub token for Copilot', help: 'A token of an account with a Copilot seat. Never the bot App credentials.', env: 'AGENT_PROVIDER_GITHUB_TOKEN' },
    delivery: { kind: 'authenticate', resource: 'https://api.github.com' },
    models: [],
});

export const claudeCodeProvider = hostProvider({
    id: 'claude-code',
    name: 'Claude',
    description: 'Claude through the VS Code agent host, using an Anthropic API key.',
    homepage: 'https://www.anthropic.com',
    hostProvider: 'claude',
    aliases: ['claude'],
    secret: { key: 'apiKey', label: 'Anthropic API key', help: 'Passed to the worker as a model credential.', env: 'ANTHROPIC_API_KEY' },
    delivery: { kind: 'env', name: 'ANTHROPIC_API_KEY' },
    models: [],
});

export const codexCliProvider = hostProvider({
    id: 'codex-cli',
    name: 'Codex',
    description: 'OpenAI Codex through the VS Code agent host, using an OpenAI API key.',
    homepage: 'https://openai.com',
    hostProvider: 'codex',
    aliases: ['codex'],
    secret: { key: 'apiKey', label: 'OpenAI API key', help: 'Passed to the worker as a model credential.', env: 'OPENAI_API_KEY' },
    delivery: { kind: 'env', name: 'OPENAI_API_KEY' },
    models: [],
});

/**
 * Kept for callers that cannot reach the registry (and for these plugins' own tests). The authoritative list is now
 * each manifest's `aliases`; `PluginRegistry.resolveProviderId` is what the platform uses.
 * @deprecated use `PluginRegistry.resolveProviderId`
 */
const LEGACY_PROVIDER_IDS: Record<string, string> = {
    copilot: 'copilot-cli',
    copilotcli: 'copilot-cli',
    claude: 'claude-code',
    codex: 'codex-cli',
};

export function providerPluginId(stored: string): string {
    return LEGACY_PROVIDER_IDS[stored] ?? stored;
}
