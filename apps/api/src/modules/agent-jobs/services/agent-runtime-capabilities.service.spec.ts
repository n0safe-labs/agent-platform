import { describe, expect, it, vi } from 'vitest';
import { AgentRuntimeCapabilitiesService } from './agent-runtime-capabilities.service';

function createCapabilities(name: string, ok = true, webMode = 'off') {
    const runtime = { name, healthCheck: vi.fn().mockResolvedValue({ ok, detail: ok ? undefined : 'no engine' }) };
    const env = { get: vi.fn((key: string, fallback?: unknown) => (key === 'AGENT_WEB_MODE' ? webMode : fallback)) };
    const service = new AgentRuntimeCapabilitiesService(runtime as never, env as never);
    return { service, runtime };
}

describe('AgentRuntimeCapabilitiesService', () => {
    it('reports what a healthy Docker runtime really provides', async () => {
        const { service } = createCapabilities('docker');
        const caps = await service.get();

        expect(caps).toMatchObject({
            runtime: 'docker',
            docker: true,
            git: true,
            shell: true,
            mcp: true,
            steering: true,
            pause: true,
            browser: false,
            lsp: false,
            checkpoints: false,
            canary: false,
            warmPool: false,
            draining: false,
            kubernetes: false,
            ssh: false,
            deterministicClock: false,
        });
        expect(caps.unavailable.browser).toBeTruthy();
        expect(caps.unavailable.checkpoints).toContain('does not write or restore');
    });

    it('reports no worker features for the fake runtime', async () => {
        const { service } = createCapabilities('fake');
        const caps = await service.get();

        expect(caps.docker).toBe(false);
        expect(caps.git).toBe(false);
        expect(caps.shell).toBe(false);
        expect(caps.mcp).toBe(false);
        // Control-plane features do not depend on a worker.
        expect(caps.steering).toBe(true);
        expect(caps.pause).toBe(true);
        expect(caps.unavailable.git).toContain('No healthy worker runtime');
    });

    it('reports an unhealthy runtime without inventing capabilities', async () => {
        const { service } = createCapabilities('docker', false);
        const caps = await service.get();

        expect(caps.docker).toBe(false);
        expect(caps.git).toBe(false);
        expect(caps.detail).toContain('unhealthy');
    });

    it('caches the probe briefly instead of hitting the runtime on every request', async () => {
        const { service, runtime } = createCapabilities('docker');
        await service.get();
        await service.get();
        expect(runtime.healthCheck).toHaveBeenCalledTimes(1);
    });
});
