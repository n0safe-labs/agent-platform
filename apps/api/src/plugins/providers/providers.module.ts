import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { createOpenAiCompatibleProvider } from './openai-compatible';
import { claudeCodeProvider, codexCliProvider, copilotCliProvider } from './vscode-host';

export const nineRouterProvider = createOpenAiCompatibleProvider({
    id: '9router',
    name: '9router',
    description: 'Route every model through a 9router instance: one endpoint, combos and fallbacks, any subscription or API.',
    homepage: 'https://github.com/decolua/9router',
    defaultBaseUrl: 'http://9router:20128/v1',
    keyEnv: 'NINE_ROUTER_API_KEY',
    baseUrlEnv: 'NINE_ROUTER_BASE_URL',
    machineHint: 'A 9router running on your machine: use http://host.docker.internal:20128/v1 for both addresses (9router must listen on 0.0.0.0, not only on 127.0.0.1).',
});

export const openAiCompatibleProvider = createOpenAiCompatibleProvider({
    id: 'openai-compatible',
    name: 'OpenAI-compatible API',
    description: 'Any endpoint that speaks the OpenAI API: LiteLLM, vLLM, Ollama, OpenRouter, OpenAI itself.',
    keyEnv: 'OPENAI_COMPATIBLE_API_KEY',
    baseUrlEnv: 'OPENAI_COMPATIBLE_BASE_URL',
});

/** Registers the built-in agent providers. Each is an ordinary plugin: nothing here is special-cased by the platform. */
@Injectable()
export class BuiltinProviders implements OnModuleInit {
    constructor(private readonly registry: PluginRegistry) {}

    onModuleInit(): void {
        for (const provider of [copilotCliProvider, claudeCodeProvider, codexCliProvider, nineRouterProvider, openAiCompatibleProvider]) {
            this.registry.register(provider, 'builtin');
        }
    }
}

@Module({ providers: [BuiltinProviders] })
export class ProvidersPluginModule {}
