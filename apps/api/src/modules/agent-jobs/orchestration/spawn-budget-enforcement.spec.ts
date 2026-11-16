import { describe, expect, it, vi } from 'vitest';
import { AgentSpawnService } from '../services/agent-spawn.service';

const out = (requests: unknown[]) => `ok\n\`\`\`agent-spawn\n${JSON.stringify({ requests })}\n\`\`\``;

describe('AgentSpawnService budget contract', () => {
    it('refuses a spawn once the parent pool is reserved, before creating another issue', async () => {
        const job = {
            id: 'parent-1',
            repositoryFullName: 'acme/app',
            sourcePlugin: 'github',
            sourceScope: 'acme/app',
            codePlugin: 'github',
            issueNumber: 7,
            policySnapshot: { spawnBudgetPool: { maxSteps: 2, maxMinutes: 2, maxCostUsd: null } },
        } as never;
        const jobs = {
            spawnSubAgent: vi.fn().mockImplementation(async () => ({ spawned: true, job: { id: `child-${Math.random()}`, policySnapshot: null } })),
            listChildren: vi.fn().mockResolvedValue([]),
        };
        const events = { record: vi.fn().mockResolvedValue({}) };
        const gateway = { createIssue: vi.fn().mockImplementation(async () => ({ number: 42, url: 'u' })), formatRef: (scope: string, number: number) => `${scope}#${number}` };
        const service = new AgentSpawnService(jobs as never, events as never, { for: () => gateway } as never);
        const config = { createSubAgents: true, createIssues: true, maxSubAgents: 5, maxSteps: 2, jobTimeoutSeconds: 120, scopeRepositories: [] } as never;

        const outcome = await service.process(job, config, out([{ title: 'One' }, { title: 'Two' }, { title: 'Three' }]));

        expect(gateway.createIssue).toHaveBeenCalledTimes(2);
        expect(jobs.spawnSubAgent).toHaveBeenCalledTimes(2);
        expect(outcome.subAgentsSpawned).toBe(2);
        expect(outcome.refused[0]?.reason).toContain('sub-agent budget exceeded');
        expect(events.record).toHaveBeenCalledWith('parent-1', 'agent.spawn_budget', expect.anything());
    });
});
