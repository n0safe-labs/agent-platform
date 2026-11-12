import { Inject, Injectable } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { AgentHostClient } from '../ahp/ahp-client';
import { WORKER_RUNTIME, type WorkerRuntime } from '../worker/worker-runtime.interface';

/** Providers the platform knows how to request from an AHP host. */
const KNOWN_PROVIDERS = [
    { id: 'copilotcli', name: 'GitHub Copilot' },
    { id: 'claude', name: 'Claude' },
    { id: 'codex', name: 'Codex' },
];

@Injectable()
export class AgentRuntimeHealthService {
    constructor(
        @Inject(WORKER_RUNTIME) private readonly runtime: WorkerRuntime,
        private readonly env: EnvService,
    ) {}

    /** Whether the controller holds an unattended credential for the provider (not that the host accepted it). */
    private credentialsConfigured(provider: string): boolean {
        const forwarded = this.env
            .get('AGENT_WORKER_ENV_ALLOWLIST')
            .split(',')
            .map((name) => name.trim());
        const has = (name: string) => forwarded.includes(name) && Boolean(process.env[name]);
        switch (provider) {
            case 'copilotcli':
                return Boolean(this.env.get('AGENT_PROVIDER_GITHUB_TOKEN'));
            case 'claude':
                return has('ANTHROPIC_API_KEY');
            case 'codex':
                return has('OPENAI_API_KEY');
            default:
                return false;
        }
    }

    async getHealth() {
        const worker = await this.runtime.healthCheck();
        return {
            workerRuntime: {
                name: this.runtime.name,
                ok: worker.ok,
                detail: worker.detail,
            },
            // Recorded tested integration version; surfaced so operators can audit it.
            ahpProtocolVersion: AgentHostClient.TESTED_VERSION,
            // `available` = an unattended credential is configured. Whether the host accepts it can
            // only be known by a live session, which reports a precise failure if it does not.
            providers: KNOWN_PROVIDERS.map((provider) => ({
                ...provider,
                available: this.credentialsConfigured(provider.id),
            })),
        };
    }
}
