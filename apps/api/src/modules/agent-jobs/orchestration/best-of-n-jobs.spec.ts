import { describe, expect, it } from 'vitest';
import { BestOfNJobsService } from './best-of-n-jobs.service';

type Child = Record<string, any>;
type Recorded = { type: string; payload: Record<string, unknown> | null };

function harness(options: { maxSubAgents?: number; maxSteps?: number } = {}) {
    const parent = {
        id: '11111111-1111-4111-8111-111111111111',
        state: 'SUCCEEDED',
        parentJobId: null,
        sourcePlugin: 'github',
        sourceScope: 'acme/app',
        repositoryFullName: 'acme/app',
        issueNumber: 7,
        issueTitle: 'Fix the flaky test',
        targetType: 'issue',
        role: 'issue_solver',
        prompt: 'Make the suite green',
        policySnapshot: null,
        startedAt: null,
        finishedAt: null,
        resultSummary: null,
    };
    const children: Child[] = [];
    const eventsLog: Recorded[] = [];
    const spawnCalls: Array<Record<string, any>> = [];

    const jobs = {
        getJobOrThrow: async (id: string) => {
            if (id !== parent.id) throw new Error('not found');
            return parent;
        },
        listChildren: async () => children,
        spawnSubAgent: async (input: Record<string, any>) => {
            spawnCalls.push(input);
            const job: Child = {
                id: `candidate-${children.length + 1}`,
                state: 'QUEUED',
                parentJobId: parent.id,
                repositoryFullName: input.repositoryFullName,
                sourcePlugin: input.sourcePlugin,
                issueNumber: input.issueNumber,
                issueTitle: input.title,
                prompt: input.prompt,
                targetType: input.targetType,
                role: input.role,
                policySnapshot: null,
                startedAt: null,
                finishedAt: null,
                resultSummary: null,
            };
            children.push(job);
            return { spawned: true, job };
        },
    };
    const configs = {
        findByScope: async () => ({ maxSubAgents: options.maxSubAgents ?? 4, maxSteps: options.maxSteps ?? 40, jobTimeoutSeconds: 1200 }),
    };
    const events = {
        record: async (_jobId: string, type: string, input: { payload?: Record<string, unknown> }) => {
            eventsLog.push({ type, payload: input.payload ?? null });
            return {};
        },
        history: async () =>
            eventsLog.map((event, index) => ({
                id: String(index),
                seq: index,
                type: event.type,
                level: 'info',
                message: null,
                payload: event.payload,
                createdAt: new Date().toISOString(),
            })),
    };
    const flags = {
        patch: async (id: string, values: Record<string, unknown>) => {
            const job = children.find((child) => child.id === id);
            if (!job) return null;
            Object.assign(job, values);
            return job;
        },
    };

    const service = new BestOfNJobsService(jobs as never, configs as never, events as never, flags as never);
    return { service, parent, children, spawnCalls, eventsLog };
}

describe('BestOfNJobsService', () => {
    it('creates N candidates with distinct labels and seeds', async () => {
        const { service, children, spawnCalls } = harness();
        const result = await service.create('11111111-1111-4111-8111-111111111111', { count: 3 });

        expect(result.candidates).toHaveLength(3);
        expect(result.refused).toEqual([]);
        expect(spawnCalls).toHaveLength(3);
        expect(spawnCalls.map((call) => call.title)).toEqual([
            'Fix the flaky test [candidate-1/3]',
            'Fix the flaky test [candidate-2/3]',
            'Fix the flaky test [candidate-3/3]',
        ]);
        const seeds = spawnCalls.map((call) => /Seed: ([a-f0-9]+)/.exec(call.prompt)?.[1]);
        expect(new Set(seeds).size).toBe(3);
        expect(children.every((child) => child.policySnapshot.bestOfN.groupId === result.groupId)).toBe(true);
        expect(children.every((child) => child.policySnapshot.spawnBudget.maxSteps === 10)).toBe(true);
    });

    it('refuses candidates the parent budget cannot cover', async () => {
        const { service, spawnCalls, eventsLog } = harness({ maxSubAgents: 2, maxSteps: 40 });
        const result = await service.create('11111111-1111-4111-8111-111111111111', { count: 3 });

        expect(result.candidates).toHaveLength(2);
        expect(spawnCalls).toHaveLength(2);
        expect(result.refused[0]?.reason).toContain('budget exceeded');
        expect(eventsLog.some((event) => event.type === 'job.best_of_n_started')).toBe(true);
    });

    it('records a person pick and exposes it in the list', async () => {
        const { service } = harness();
        await service.create('11111111-1111-4111-8111-111111111111', { count: 2 });
        const picked = await service.pick('11111111-1111-4111-8111-111111111111', 'candidate-2', 'alice');

        expect(picked.winner).toBe(true);
        const listed = await service.list('11111111-1111-4111-8111-111111111111');
        expect(listed.winner).toBe('candidate-2');
        expect(listed.candidates.find((candidate) => candidate.jobId === 'candidate-2')?.winner).toBe(true);
        expect(listed.candidates.find((candidate) => candidate.jobId === 'candidate-1')?.winner).toBe(false);
    });

    it('rejects a candidate outside the group', async () => {
        const { service } = harness();
        await service.create('11111111-1111-4111-8111-111111111111', { count: 1 });
        await expect(service.pick('11111111-1111-4111-8111-111111111111', 'someone-else', 'alice')).rejects.toThrow('does not belong');
    });
});
