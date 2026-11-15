import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { agentRuntimeCapabilitiesSchema } from '@agent-platform/api-contracts';
import { EnvService } from '@/config/env/env.module';
import { WORKER_RUNTIME, type WorkerRuntime } from '@/core/agent-runtime/worker/worker-runtime.interface';

export type RuntimeCapabilities = z.infer<typeof agentRuntimeCapabilitiesSchema>;

const CACHE_MS = 15_000;

/**
 * Reports what the configured runtime can really do. A missing feature is false and says why; nothing is advertised
 * on the strength of a future plan. Steering and pause are controller features, so they stay true when the worker is down.
 */
@Injectable()
export class AgentRuntimeCapabilitiesService {
    private cached?: { at: number; value: RuntimeCapabilities };

    constructor(
        @Inject(WORKER_RUNTIME) private readonly runtime: WorkerRuntime,
        private readonly env: EnvService,
    ) {}

    async get(): Promise<RuntimeCapabilities> {
        if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.value;
        const value = await this.probe();
        this.cached = { at: Date.now(), value };
        return value;
    }

    private async probe(): Promise<RuntimeCapabilities> {
        const health = await this.runtime.healthCheck().catch((error) => ({ ok: false, detail: error instanceof Error ? error.message : 'health check failed' }));
        const real = health.ok && this.runtime.name !== 'fake';
        const docker = real && (this.runtime.name === 'docker' || this.runtime.name === 'swarm');
        const webMode = this.env.get('AGENT_WEB_MODE');

        const unavailable: Record<string, string> = {};
        const off = (feature: string, why: string) => void (unavailable[feature] = why);
        if (!docker) off('docker', real ? `The ${this.runtime.name} runtime does not use Docker` : 'No healthy worker runtime: no containers are created');
        if (!real) {
            for (const feature of ['git', 'shell', 'mcp']) off(feature, 'No healthy worker runtime');
        }
        off('browser', `No browser automation is configured; web fetching is ${webMode === 'off' ? 'off' : `limited by AGENT_WEB_MODE=${webMode}`}`);
        off('lsp', 'No language server is attached to workers');
        off('checkpoints', 'Checkpoint metadata can be stored, but the worker does not write or restore file state yet; replay starts from the task');
        off('canary', 'No canary or staged rollout of workers');
        off('warmPool', 'No pre-warmed worker pool');
        off('draining', 'Workers are stopped one by one; the runtime has no draining mode');
        off('kubernetes', 'Only the Docker/Swarm/fake runtimes are implemented');
        off('ssh', 'No SSH transport to remote workers');

        return {
            runtime: this.runtime.name,
            docker,
            git: real,
            shell: real,
            browser: false,
            lsp: false,
            mcp: real,
            steering: true,
            pause: true,
            checkpoints: false,
            canary: false,
            warmPool: false,
            draining: false,
            kubernetes: false,
            ssh: false,
            deterministicClock: false,
            detail: `${this.runtime.name} runtime ${health.ok ? 'healthy' : `unhealthy${health.detail ? `: ${health.detail}` : ''}`}`,
            unavailable,
        };
    }
}
