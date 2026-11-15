import { describe, expect, it, vi } from 'vitest';
import type { SchedulingCounts } from '../repositories/agent-jobs.repository';
import {
    applyWarmPool,
    buildCapacitySnapshot,
    canAdmit,
    checkCapabilities,
    chooseCanary,
    orderClaimable,
    projectKey,
    quotaLimitsFrom,
    quotaRequestFor,
    requiredCapabilitiesFor,
    resolveCanaryConfig,
    retryAt,
    warmPoolPolicyFrom,
    withClaim,
} from './scheduler-policy';

const counts = (overrides: Partial<SchedulingCounts> = {}): SchedulingCounts => ({
    active: 0,
    queued: 0,
    byProject: [],
    activeByUser: {},
    activeByModel: {},
    ...overrides,
});

const at = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    repositoryFullName: 'acme/app',
    priority: 0,
    createdAt: 0,
    ...overrides,
});

describe('orderClaimable', () => {
    it('never lets a lower-priority job of another project jump a higher-priority one', () => {
        const ordered = orderClaimable([
            at('a-high', { priority: 5 }),
            at('b-low', { sourceScope: 'acme/other', priority: 0 }),
            at('b-high', { sourceScope: 'acme/other', priority: 5 }),
        ]);
        expect(ordered.slice(0, 2).map((job) => job.priority)).toEqual([5, 5]);
        expect(ordered[2]?.id).toBe('b-low');
    });

    it('shares equal-priority work between projects instead of draining one first', () => {
        const ordered = orderClaimable([
            at('a1'),
            at('a2'),
            at('a3'),
            at('b1', { sourceScope: 'acme/other' }),
            at('b2', { sourceScope: 'acme/other' }),
            at('b3', { sourceScope: 'acme/other' }),
        ]);
        const projects = ordered.map((job) => projectKey(job));
        expect(projects.slice(0, 2)).toEqual(['github:acme/app', 'github:acme/other']);
    });

    it('is deterministic regardless of input order', () => {
        const jobs = [at('a1'), at('b1', { sourceScope: 'acme/other' }), at('a2')];
        expect(orderClaimable(jobs).map((job) => job.id)).toEqual(
            orderClaimable([...jobs].reverse()).map((job) => job.id),
        );
    });
});

describe('quotas', () => {
    it('reads operator limits, treating zero as unlimited', () => {
        const limits = quotaLimitsFrom(
            { AGENT_USER_MAX_CONCURRENT: '2', AGENT_MODEL_MAX_CONCURRENT: '0', AGENT_MAX_QUEUE: '7' },
            3,
        );
        expect(limits.projectConcurrency).toBe(3);
        expect(limits.userConcurrency).toBe(2);
        expect(limits.modelConcurrency).toBe(Number.MAX_SAFE_INTEGER);
        expect(limits.maxQueue).toBe(7);
    });

    it('refuses a full queue before concurrency and defers only that case', () => {
        const limits = quotaLimitsFrom({ AGENT_MAX_QUEUE: '1' }, 5);
        const request = quotaRequestFor({ sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', triggerActor: 'ada' });
        const decision = canAdmit(limits, request, counts({ queued: 1 }));
        expect(decision).toMatchObject({ admit: false, reason: 'queue-full' });
        expect(retryAt(decision, 1_000)?.getTime()).toBe(2_000);
    });

    it('applies per-project, per-user and per-model concurrency', () => {
        const limits = quotaLimitsFrom({ AGENT_USER_MAX_CONCURRENT: '1', AGENT_MODEL_MAX_CONCURRENT: '1' }, 2);
        const request = quotaRequestFor(
            { sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', triggerActor: 'ada', agentModel: 'm1' },
            null,
        );
        expect(canAdmit(limits, request, counts({ activeByUser: { ada: 1 } }))).toMatchObject({
            admit: false,
            dimension: 'user',
        });
        expect(canAdmit(limits, request, counts({ activeByModel: { m1: 1 } }))).toMatchObject({
            admit: false,
            dimension: 'model',
        });
    });

    it('books a claim so the next decision in the same tick sees it', () => {
        const request = quotaRequestFor({ sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app' });
        const booked = withClaim(
            counts({ active: 1, queued: 2, byProject: [{ project: 'github:acme/app', active: 1, queued: 2 }] }),
            request,
        );
        expect(booked.active).toBe(2);
        expect(booked.queued).toBe(1);
        expect(booked.byProject[0]).toEqual({ project: 'github:acme/app', active: 2, queued: 1 });
        expect(booked.activeByUser.anonymous).toBe(1);
    });
});

describe('capabilities', () => {
    it('requires shell only for work that changes files, and honours an explicit list', () => {
        expect(requiredCapabilitiesFor({ role: 'issue_solver' })).toEqual(['git', 'shell']);
        expect(requiredCapabilitiesFor({ role: 'code_reviewer' })).toEqual(['git']);
        expect(requiredCapabilitiesFor({ role: 'issue_solver', policySnapshot: { requiredCapabilities: ['git', 'browser'] } })).toEqual([
            'git',
            'browser',
        ]);
    });

    it('reports every missing feature with the runtime reason', () => {
        expect(
            checkCapabilities(['git', 'shell'], {
                git: { supported: true },
                shell: { supported: false, reason: 'No healthy worker runtime' },
            }),
        ).toEqual({ ok: false, missing: [{ feature: 'shell', reason: 'No healthy worker runtime' }] });
    });
});

describe('canary', () => {
    it('stays stable unless a percentage and both images are configured', () => {
        expect(resolveCanaryConfig({ percent: '25', canaryImage: 'agent:canary' }, 'docker')).toBeNull();
        expect(resolveCanaryConfig({ percent: '0', canaryImage: 'c', stableImage: 's' }, 'docker')).toBeNull();
        expect(resolveCanaryConfig({ percent: '25', canaryImage: 'c', stableImage: 's' }, 'docker')).toMatchObject({
            percent: 25,
            stable: { adapterId: 'docker', image: 's' },
            canary: { adapterId: 'docker', image: 'c' },
        });
    });

    it('routes the same job id to the same lane', () => {
        const config = resolveCanaryConfig({ percent: '50', canaryImage: 'c', stableImage: 's' }, 'docker');
        expect(chooseCanary('job-1', config)).toEqual(chooseCanary('job-1', config));
        expect(chooseCanary('job-1', null)).toBeNull();
    });
});

describe('warm pool', () => {
    it('does nothing when the runtime has no warm-pool hooks', async () => {
        const policy = warmPoolPolicyFrom({ AGENT_WARM_POOL_DESIRED: '2' });
        expect(await applyWarmPool({ name: 'docker' }, policy, 1_000)).toBeNull();
    });

    it('plans through the hooks an adapter exposes', async () => {
        const applyWarmPoolPlan = vi.fn().mockResolvedValue(undefined);
        const runtime = { listWarmWorkers: vi.fn().mockResolvedValue([{ id: 'w1', state: 'idle' }]), applyWarmPoolPlan };
        const policy = warmPoolPolicyFrom({ AGENT_WARM_POOL_DESIRED: '2', AGENT_WARM_POOL_MAX: '3', AGENT_WARM_POOL_IDLE_TTL_MS: '60000' });
        const plan = await applyWarmPool(runtime, policy, 1_000);
        expect(plan?.start).toBe(1);
        expect(applyWarmPoolPlan).toHaveBeenCalledWith(plan);
    });

    it('is disabled when no desired size is set', () => {
        expect(warmPoolPolicyFrom({})).toBeNull();
    });
});

describe('buildCapacitySnapshot', () => {
    it('exposes totals, per-project counts, drain state and canary share', () => {
        const snapshot = buildCapacitySnapshot({
            counts: counts({ active: 2, queued: 1, byProject: [{ project: 'github:acme/app', active: 2, queued: 1 }] }),
            drainState: 'accepting',
            globalMax: 4,
            canary: resolveCanaryConfig({ percent: '10', canaryImage: 'c', stableImage: 's' }, 'docker'),
            now: 5,
        });
        expect(snapshot).toMatchObject({ at: 5, drainState: 'accepting', globalMax: 4, canaryPercent: 10 });
        expect(snapshot.counts.byProject).toHaveLength(1);
    });
});
