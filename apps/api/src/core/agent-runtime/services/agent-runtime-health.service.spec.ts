import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnvService } from '@/config/env/env.module';
import { FakeWorkerRuntime } from '../worker/fake-worker-runtime.service';
import { AgentRuntimeHealthService } from './agent-runtime-health.service';

const envOf = (values: Record<string, string>): EnvService =>
    ({ get: (key: string) => values[key] ?? '' }) as unknown as EnvService;

const serviceFor = (runtime: FakeWorkerRuntime, buildSha?: string) => {
    if (buildSha === undefined) delete process.env.AGENT_BUILD_SHA;
    else process.env.AGENT_BUILD_SHA = buildSha;
    const env = envOf({ AGENT_WORKER_IMAGE: 'agent-platform-worker:local', AGENT_WORKER_IMAGE_NATIVE: 'agent-platform-worker:native' });
    return new AgentRuntimeHealthService(runtime, env);
};

afterEach(() => {
    delete process.env.AGENT_BUILD_SHA;
});

describe('runtime health: worker images', () => {
    it('lists the images that are missing on the engine', async () => {
        const runtime = new FakeWorkerRuntime();
        runtime.setImage('agent-platform-worker:local', { exists: false });
        const health = await serviceFor(runtime).getHealth();
        expect(health.workerImages.missing).toEqual(['agent-platform-worker:local']);
        expect(health.workerImages.images.find((entry) => entry.image === 'agent-platform-worker:local')?.status).toBe('missing');
        expect(health.workerImages.warnings.join(' ')).toContain('agent-platform-worker:local');
    });

    it('warns when an image was built from a different revision than this API', async () => {
        const runtime = new FakeWorkerRuntime();
        runtime.setImage('agent-platform-worker:native', { exists: true, sourceSha: 'aaaaaaaa' });
        runtime.setImage('agent-platform-worker:local', { exists: true, sourceSha: 'bbbbbbbb' });
        const health = await serviceFor(runtime, 'bbbbbbbb').getHealth();
        expect(health.workerImages.buildSha).toBe('bbbbbbbb');
        expect(health.workerImages.stale).toEqual(['agent-platform-worker:native']);
        expect(health.workerImages.images.find((entry) => entry.image === 'agent-platform-worker:local')?.status).toBe('match');
    });

    it('says unknown instead of guessing when no build sha exists', async () => {
        const runtime = new FakeWorkerRuntime();
        runtime.setImage('agent-platform-worker:native', { exists: true, sourceSha: 'aaaaaaaa' });
        const health = await serviceFor(runtime).getHealth();
        expect(health.workerImages.buildSha).toBe('unknown');
        expect(health.workerImages.images.every((entry) => entry.status === 'unknown')).toBe(true);
        expect(health.workerImages.stale).toEqual([]);
    });

    it('reports an unreachable engine as unavailable, not as a missing image', async () => {
        const runtime = new FakeWorkerRuntime();
        runtime.inspectImage = vi.fn(async () => {
            throw new Error('engine down');
        });
        const health = await serviceFor(runtime).getHealth();
        expect(health.workerImages.missing).toEqual([]);
        expect(health.workerImages.images.every((entry) => entry.status === 'unavailable')).toBe(true);
        expect(health.workerImages.images[0]?.detail).toContain('engine down');
    });
});
