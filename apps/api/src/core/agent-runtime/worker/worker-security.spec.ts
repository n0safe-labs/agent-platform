import { describe, expect, it, vi } from 'vitest';

const created: { container?: any; service?: any } = {};
vi.mock('./docker-client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./docker-client')>()),
    createDockerClient: () => ({
        createContainer: async (options: unknown) => {
            created.container = options;
            return { id: 'cid' };
        },
        createService: async (options: unknown) => {
            created.service = options;
            return { id: 'sid' };
        },
        info: async () => ({ Swarm: { NodeID: 'node-1', LocalNodeState: 'active', ControlAvailable: true } }),
    }),
}));

const { DockerWorkerRuntime } = await import('./docker-worker-runtime.service');
const { SwarmWorkerRuntime } = await import('./swarm-worker-runtime.service');

const spec = {
    jobId: 'job-1',
    name: 'agent-platform-x',
    image: 'img:tag',
    env: { AHP_TOKEN: 't', AHP_PORT: '8790' },
    networkName: 'workers',
    cpus: '1.5',
    memoryMb: 1024,
    pidsLimit: 300,
};

describe('worker security baseline', () => {
    it('docker workers: reach the host only through the mapping they are given, never by default in the spec', async () => {
        await new DockerWorkerRuntime().createWorker(spec);
        expect(created.container.HostConfig.ExtraHosts).toBeUndefined();
        await new DockerWorkerRuntime().createWorker({ ...spec, extraHosts: ['host.docker.internal:host-gateway'] });
        expect(created.container.HostConfig.ExtraHosts).toEqual(['host.docker.internal:host-gateway']);
        // Giving a worker a route to the host must not weaken anything else.
        expect(created.container.HostConfig.Privileged).toBe(false);
        expect(created.container.HostConfig.CapDrop).toEqual(['ALL']);
        expect(created.container.HostConfig.NetworkMode).toBe('workers');
        expect(created.container.HostConfig.PortBindings).toBeUndefined();
    });

    it('docker workers: never privileged, no caps, no-new-privileges, limited, no host binds or ports', async () => {
        await new DockerWorkerRuntime().createWorker(spec);
        const host = created.container.HostConfig;
        expect(host.Privileged).toBe(false);
        expect(host.CapDrop).toEqual(['ALL']);
        expect(host.CapAdd).toBeUndefined();
        expect(host.SecurityOpt).toContain('no-new-privileges:true');
        expect(host.Memory).toBe(1024 * 1024 * 1024);
        expect(host.MemorySwap).toBe(host.Memory); // no swap escape hatch
        expect(host.NanoCpus).toBe(1_500_000_000);
        expect(host.PidsLimit).toBe(300);
        expect(host.Binds).toBeUndefined();
        expect(host.Mounts).toBeUndefined();
        expect(host.PortBindings).toBeUndefined();
        expect(host.PublishAllPorts).toBeUndefined();
        expect(host.NetworkMode).toBe('workers');
        expect(created.container.ExposedPorts).toBeUndefined();
        expect(JSON.stringify(created.container)).not.toMatch(/docker\.sock/);
    });

    it('swarm workers: same baseline, single-use, node-pinned, tmpfs only', async () => {
        await new SwarmWorkerRuntime().createWorker(spec);
        const task = created.service.TaskTemplate;
        expect(task.ContainerSpec.CapabilityDrop).toEqual(['ALL']);
        expect(task.ContainerSpec.Privileges.NoNewPrivileges).toBe(true);
        expect(task.ContainerSpec.Mounts).toEqual([expect.objectContaining({ Type: 'tmpfs', Target: '/tmp' })]);
        expect(task.Resources.Limits).toMatchObject({ MemoryBytes: 1024 * 1024 * 1024, Pids: 300, NanoCPUs: 1_500_000_000 });
        expect(task.RestartPolicy.Condition).toBe('none');
        expect(task.Placement.Constraints).toEqual(['node.id==node-1']);
        expect(created.service.Mode.Replicated.Replicas).toBe(0); // created paused
        expect(created.service.EndpointSpec.Mode).toBe('dnsrr'); // no VIP / published ports
        expect(JSON.stringify(created.service)).not.toMatch(/docker\.sock|Privileged":true/);
    });

    it('never lets a spec choose mounts, privileges or flags: WorkerSpec has no such fields', () => {
        const allowed = ['jobId', 'name', 'image', 'env', 'labels', 'networkName', 'cpus', 'memoryMb', 'pidsLimit', 'command'];
        // Compile-time guarantee mirrored at runtime: extra keys are simply ignored by the adapters.
        const hostile = { ...spec, Privileged: true, Binds: ['/:/host'], CapAdd: ['SYS_ADMIN'] } as never;
        return new DockerWorkerRuntime().createWorker(hostile).then(() => {
            const host = created.container.HostConfig;
            expect(host.Privileged).toBe(false);
            expect(host.Binds).toBeUndefined();
            expect(host.CapAdd).toBeUndefined();
            expect(allowed).toContain('image');
        });
    });

    it('labels workers with this controller instance so other controllers never reap them', async () => {
        process.env.AGENT_INSTANCE_ID = 'prod-a';
        try {
            await new DockerWorkerRuntime().createWorker(spec);
            expect(created.container.Labels['agent-platform.instance']).toBe('prod-a');
            expect(created.container.Labels['agent-platform.managed']).toBe('true');
            await new SwarmWorkerRuntime().createWorker(spec);
            expect(created.service.Labels['agent-platform.instance']).toBe('prod-a');
        } finally {
            delete process.env.AGENT_INSTANCE_ID;
        }
    });
});
