import { Inject, Injectable } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { AgentHostClient } from '../ahp/ahp-client';
import { apiBuildSha, stalenessOf, type ImageStaleness } from '../worker/image';
import { WORKER_RUNTIME, type ImageInspection, type WorkerRuntime } from '../worker/worker-runtime.interface';

/** Providers the platform knows how to request from an AHP host. */
const KNOWN_PROVIDERS = [
    { id: 'copilotcli', name: 'GitHub Copilot' },
    { id: 'claude', name: 'Claude' },
    { id: 'codex', name: 'Codex' },
];

export interface ImageHealth {
    image: string;
    /** null when the probe itself failed (engine unreachable): not the same as "missing". */
    present: boolean | null;
    sourceSha: string | null;
    /** The revision this API was built from; null when the build injected none. */
    buildSha: string | null;
    status: ImageStaleness | 'missing' | 'unavailable';
    detail?: string;
}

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

    /** The worker images this controller will start: present on the engine? built from this API's revision? */
    private async imageHealth() {
        const images = [...new Set([this.env.get('AGENT_WORKER_IMAGE'), this.env.get('AGENT_WORKER_IMAGE_NATIVE')].filter(Boolean))];
        const probe = this.runtime.inspectImage;
        const buildSha = apiBuildSha();
        const entries: ImageHealth[] = [];
        for (const image of images) {
            if (typeof probe !== 'function') {
                entries.push({ image, present: null, sourceSha: null, buildSha, status: 'unknown' });
                continue;
            }
            let inspection: ImageInspection;
            try {
                inspection = await probe.call(this.runtime, image);
            } catch (error) {
                entries.push({
                    image,
                    present: null,
                    sourceSha: null,
                    buildSha,
                    status: 'unavailable',
                    detail: error instanceof Error ? error.message : 'image probe failed',
                });
                continue;
            }
            if (!inspection.exists) {
                entries.push({ image, present: false, sourceSha: null, buildSha, status: 'missing' });
                continue;
            }
            entries.push({ image, present: true, sourceSha: inspection.sourceSha ?? null, buildSha, status: stalenessOf(inspection.sourceSha, buildSha) });
        }
        return {
            // No build sha means "unknown": the platform never guesses a revision it was not built with.
            buildSha: buildSha ?? 'unknown',
            images: entries,
            missing: entries.filter((entry) => entry.status === 'missing').map((entry) => entry.image),
            stale: entries.filter((entry) => entry.status === 'mismatch').map((entry) => entry.image),
            warnings: [
                ...entries
                    .filter((entry) => entry.status === 'missing')
                    .map((entry) => `Worker image ${entry.image} is not on this engine; jobs that need it fail with the build hint.`),
                ...entries
                    .filter((entry) => entry.status === 'mismatch')
                    .map((entry) => `Worker image ${entry.image} was built from ${entry.sourceSha}, but this API from ${entry.buildSha}; rebuild the image before the next rollout.`),
            ],
        };
    }

    async getHealth() {
        const worker = await this.runtime.healthCheck();
        return {
            workerRuntime: {
                name: this.runtime.name,
                ok: worker.ok,
                detail: worker.detail,
            },
            workerImages: await this.imageHealth(),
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
