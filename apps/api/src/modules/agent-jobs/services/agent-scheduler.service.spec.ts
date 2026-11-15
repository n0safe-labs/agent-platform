import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentSchedulerService } from './agent-scheduler.service';
import type { SchedulingCounts } from '../repositories/agent-jobs.repository';

const counts = (overrides: Partial<SchedulingCounts> = {}): SchedulingCounts => ({
    active: 0,
    queued: 0,
    byProject: [],
    activeByUser: {},
    activeByModel: {},
    ...overrides,
});

const CAPABILITIES = {
    git: true,
    shell: true,
    browser: false,
    mcp: true,
    unavailable: { browser: 'No browser automation is configured' },
} as never;

function createScheduler(jobs: any[], options: { counts?: SchedulingCounts; capabilities?: unknown; config?: unknown } = {}) {
    const env = {
        get: vi.fn((key: string, fallback?: unknown) => {
            if (key === 'AGENT_ENABLED') return true;
            if (key === 'AGENT_GLOBAL_MAX_CONCURRENT') return 4;
            return fallback;
        }),
    };
    const jobsRepository = {
        countActive: vi.fn().mockResolvedValue(0),
        countActiveByRepository: vi.fn().mockResolvedValue(0),
        schedulingCounts: vi.fn().mockResolvedValue(options.counts ?? counts({ queued: jobs.length })),
        listClaimable: vi.fn().mockResolvedValue(jobs),
        patch: vi.fn(async (id: string, values: unknown) => ({ id, ...(values as object) })),
        transition: vi.fn(async (id: string) => ({ ...jobs.find((job) => job.id === id), state: 'SCHEDULING' })),
    };
    const configsRepository = {
        findByScope: vi.fn().mockResolvedValue(options.config ?? { maxConcurrentJobs: 5 }),
    };
    const worker = { run: vi.fn().mockResolvedValue(undefined), cleanup: vi.fn() };
    const deliveries = { prune: vi.fn().mockResolvedValue(0) };
    const runtime = { name: 'docker', healthCheck: vi.fn().mockResolvedValue({ ok: true }) };
    const runtimeCapabilities = { get: vi.fn().mockResolvedValue(options.capabilities ?? CAPABILITIES) };
    const scheduler = new AgentSchedulerService(
        env as never,
        jobsRepository as never,
        configsRepository as never,
        {} as never,
        worker as never,
        deliveries as never,
        runtime as never,
        runtimeCapabilities as never,
    );
    return { scheduler, jobsRepository, worker, runtimeCapabilities };
}

const job = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    priority: 0,
    createdAt: new Date('2026-01-01'),
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    repositoryFullName: 'acme/app',
    ...overrides,
});

afterEach(() => {
    vi.unstubAllEnvs();
});

describe('AgentSchedulerService.tick', () => {
    it('claims in the order the repository returns: priority DESC, createdAt ASC', async () => {
        // The repository does the ordering; the scheduler must not reorder or skip ahead.
        const high = job('high', { priority: 10, createdAt: new Date('2026-01-02') });
        const old = job('old', { priority: 0 });
        const { scheduler, jobsRepository, worker } = createScheduler([high, old]);

        await scheduler.tick();

        expect(jobsRepository.listClaimable).toHaveBeenCalledWith(20);
        expect(worker.run.mock.calls.map(([claimed]) => claimed.id)).toEqual(['high', 'old']);
    });

    it('preserves priority across projects while sharing equal-priority work fairly', async () => {
        const alphaHigh = job('alpha-high', { priority: 5 });
        const betaLow = job('beta-low', { sourceScope: 'acme/other', repositoryFullName: 'acme/other' });
        const alphaLow = job('alpha-low');
        const { scheduler, worker } = createScheduler([betaLow, alphaLow, alphaHigh]);

        await scheduler.tick();

        expect(worker.run.mock.calls.map(([claimed]) => claimed.id)[0]).toBe('alpha-high');
        expect(worker.run.mock.calls.map(([claimed]) => claimed.id)).toContain('beta-low');
    });

    it('never claims a paused job even if it reaches the loop', async () => {
        const paused = job('paused', { paused: true, priority: 10 });
        const { scheduler, jobsRepository, worker } = createScheduler([paused]);

        await scheduler.tick();

        expect(jobsRepository.transition).not.toHaveBeenCalled();
        expect(worker.run).not.toHaveBeenCalled();
    });

    it('defers the job with retry-after when the queue is full instead of claiming', async () => {
        const queued = job('queued');
        const { scheduler, jobsRepository, worker } = createScheduler([queued], {
            counts: counts({ queued: 501 }),
        });

        await scheduler.tick();

        expect(worker.run).not.toHaveBeenCalled();
        expect(jobsRepository.patch).toHaveBeenCalledWith('queued', { nextAttemptAt: expect.any(Date) });
        const retry = jobsRepository.patch.mock.calls[0]?.[1] as { nextAttemptAt: Date };
        expect(retry.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    });

    it('keeps a project at its concurrency limit but lets another project run', async () => {
        const busyProject = job('busy');
        const otherProject = job('other', { sourceScope: 'acme/other', repositoryFullName: 'acme/other' });
        const { scheduler, worker } = createScheduler([busyProject, otherProject], {
            counts: counts({
                active: 1,
                queued: 2,
                byProject: [{ project: 'github:acme/app', active: 1, queued: 1 }],
            }),
            config: { maxConcurrentJobs: 1 },
        });

        await scheduler.tick();

        expect(worker.run.mock.calls.map(([claimed]) => claimed.id)).toEqual(['other']);
    });

    it('skips a job whose required runtime capability is missing and reports it', async () => {
        const needsShell = job('needs-shell', { role: 'issue_solver' });
        const { scheduler, jobsRepository, worker } = createScheduler([needsShell], {
            capabilities: { ...(CAPABILITIES as object), shell: false, unavailable: { shell: 'No healthy worker runtime' } },
        });

        await scheduler.tick();

        expect(jobsRepository.transition).not.toHaveBeenCalled();
        expect(worker.run).not.toHaveBeenCalled();
    });

    it('stops claiming once shutdown begins draining', async () => {
        const queued = job('queued');
        const { scheduler, jobsRepository, worker } = createScheduler([queued]);

        scheduler.onModuleDestroy();
        await scheduler.tick();

        expect(jobsRepository.transition).not.toHaveBeenCalled();
        expect(worker.run).not.toHaveBeenCalled();
        expect((await scheduler.capacitySnapshot()).drainState).toBe('drained');
    });

    it('stamps the canary adapter on the claim when a canary rollout is configured', async () => {
        vi.stubEnv('AGENT_CANARY_PERCENT', '100');
        vi.stubEnv('AGENT_CANARY_IMAGE', 'agent:canary');
        vi.stubEnv('AGENT_WORKER_IMAGE', 'agent:stable');
        vi.stubEnv('AGENT_CANARY_ADAPTER', 'docker-canary');
        const queued = job('queued');
        const { scheduler, jobsRepository } = createScheduler([queued]);

        await scheduler.tick();

        expect(jobsRepository.transition).toHaveBeenCalledWith('queued', ['QUEUED'], 'SCHEDULING', {
            workerRuntime: 'docker-canary',
        });
    });
});
