import { describe, expect, it } from 'vitest';
import { DockerRuntimeAdapter, type DockerDriver } from './docker.adapter';
import { KubernetesRuntimeAdapter } from './kubernetes.adapter';
import type { RemoteConnector } from './remote.adapter';
import { SshRuntimeAdapter } from './ssh.adapter';
import type { WorkerHandle } from './runtime-adapter';

const handle: WorkerHandle = {
    workerId: 'worker-1',
    adapterId: 'docker',
    jobId: 'job-1',
    createdAt: 1_000,
};

function dockerDriver(overrides: Partial<DockerDriver> = {}): DockerDriver {
    return {
        probe: async () => ({
            available: true,
            detail: 'socket reachable',
            capabilities: { git: { supported: true }, shell: { supported: true } },
        }),
        createWorker: async () => handle,
        startWorker: async () => undefined,
        stopWorker: async () => undefined,
        exec: async () => ({ exitCode: 0, stdout: 'ok', stderr: '', durationMs: 4 }),
        ...overrides,
    };
}

describe('KubernetesRuntimeAdapter', () => {
    it('is honestly unavailable without a connector', async () => {
        const adapter = new KubernetesRuntimeAdapter({ now: () => 5_000 });
        const report = await adapter.probeCapabilities();
        expect(report.available).toBe(false);
        expect(report.detail).toContain('No Kubernetes connector is configured');
        for (const capability of ['git', 'shell', 'browser', 'mcp'] as const) {
            expect(report.capabilities[capability]).toMatchObject({
                supported: false,
                reason: 'No Kubernetes connector is configured',
            });
        }
        expect(await adapter.createWorker({ jobId: 'job-1', image: 'agent:stable' })).toMatchObject({
            ok: false,
            error: { code: 'unsupported' },
        });
        expect(await adapter.health()).toMatchObject({ ok: false, checkedAt: 5_000 });
    });

    it('only reports what an injected connector declares', async () => {
        const connector: RemoteConnector = {
            probe: async () => ({ available: true, capabilities: { git: { supported: true } } }),
            createWorker: async () => ({ ...handle, adapterId: 'kubernetes' }),
        };
        const adapter = new KubernetesRuntimeAdapter({ connector, now: () => 6_000 });
        const report = await adapter.probeCapabilities();
        expect(report.available).toBe(true);
        expect(report.capabilities.git.supported).toBe(true);
        expect(report.capabilities.shell).toMatchObject({ supported: false });
        expect(report.capabilities.shell.reason).toContain('did not declare');
        expect(await adapter.createWorker({ jobId: 'job-1', image: 'agent:stable' })).toMatchObject({ ok: true });
        expect(await adapter.exec(handle, ['true'])).toMatchObject({ ok: false, error: { code: 'unsupported' } });
    });
});

describe('SshRuntimeAdapter', () => {
    it('reports unavailable and unsupported operations without a connector', async () => {
        const adapter = new SshRuntimeAdapter();
        expect((await adapter.probeCapabilities()).detail).toContain('No SSH connector is configured');
        expect(await adapter.rotate({ keys: ['git-token'] })).toMatchObject({
            ok: false,
            error: { code: 'unsupported' },
        });
        expect(await adapter.snapshot(handle)).toMatchObject({ ok: false, error: { code: 'unsupported' } });
    });
});

describe('DockerRuntimeAdapter', () => {
    it('is unavailable without a driver and invents no capabilities', async () => {
        const adapter = new DockerRuntimeAdapter();
        const report = await adapter.probeCapabilities();
        expect(report.available).toBe(false);
        expect(report.detail).toBe('No Docker driver is configured');
        expect(report.capabilities.git.supported).toBe(false);
        expect(await adapter.createWorker({ jobId: 'job-1', image: 'agent:stable' })).toMatchObject({
            ok: false,
            error: { code: 'unsupported' },
        });
    });

    it('delegates to an injected driver and reports only declared capabilities', async () => {
        const adapter = new DockerRuntimeAdapter({
            driver: dockerDriver({
                rotate: async () => ({ rotated: ['git-token'], at: 7_000 }),
            }),
            now: () => 7_000,
        });
        const report = await adapter.probeCapabilities();
        expect(report.available).toBe(true);
        expect(report.capabilities.docker.supported).toBe(true);
        expect(report.capabilities.git.supported).toBe(true);
        expect(report.capabilities.browser.supported).toBe(false);
        expect(report.capabilities.browser.reason).toContain('did not declare');

        expect(await adapter.exec(handle, ['true'])).toMatchObject({
            ok: true,
            value: { exitCode: 0, stdout: 'ok' },
        });
        expect(await adapter.rotate({ keys: ['git-token'] })).toEqual({
            ok: true,
            value: { rotated: ['git-token'], at: 7_000 },
        });
        expect(await adapter.snapshot(handle)).toMatchObject({ ok: false, error: { code: 'unsupported' } });
    });

    it('reports a driver probe failure as unavailable', async () => {
        const adapter = new DockerRuntimeAdapter({
            driver: dockerDriver({ probe: async () => Promise.reject(new Error('socket missing')) }),
        });
        const report = await adapter.probeCapabilities();
        expect(report.available).toBe(false);
        expect(report.detail).toContain('socket missing');
    });
});
