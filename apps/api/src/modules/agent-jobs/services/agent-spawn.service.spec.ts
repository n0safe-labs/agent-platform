import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSpawnService } from './agent-spawn.service';

const job = { id: 'parent-1', repositoryFullName: 'acme/app', sourcePlugin: 'github', sourceScope: 'acme/app', codePlugin: 'github', issueNumber: 7 } as never;
const out = (requests: unknown[]) => `ok\n\`\`\`agent-spawn\n${JSON.stringify({ requests })}\n\`\`\``;

function setup(
    config: Record<string, unknown> | null,
    spawnResult: { spawned: boolean; reason?: string } = { spawned: true },
    existingChildren = 0,
) {
    const jobs = {
        spawnSubAgent: vi.fn().mockResolvedValue({ job: {}, ...spawnResult }),
        listChildren: vi.fn().mockResolvedValue(Array.from({ length: existingChildren })),
    };
    const events = { record: vi.fn().mockResolvedValue({}) };
    const gateway = { createIssue: vi.fn().mockImplementation(async () => ({ number: 42, url: 'u' })), formatRef: (scope: string, number: number) => `${scope}#${number}` };
    const service = new AgentSpawnService(jobs as never, events as never, { for: () => gateway } as never);
    return { service, jobs, events, gateway, config: config as never };
}
const enabled = { createSubAgents: true, createIssues: true, maxSubAgents: 2, scopeRepositories: ['acme/lib'] };

describe('AgentSpawnService', () => {
    beforeEach(() => vi.clearAllMocks());

    it('creates the issue and spawns the sub-agent for an in-scope request', async () => {
        const { service, gateway, jobs, config } = setup(enabled);
        const outcome = await service.process(job, config, out([{ title: 'Fix lib', repository: 'acme/lib' }]));
        expect(gateway.createIssue).toHaveBeenCalledWith('acme/lib', expect.objectContaining({ title: 'Fix lib' }), undefined);
        expect(jobs.spawnSubAgent).toHaveBeenCalledWith(expect.objectContaining({ parentJobId: 'parent-1', repositoryFullName: 'acme/lib', issueNumber: 42 }));
        expect(outcome).toMatchObject({ requested: 1, issuesCreated: 1, subAgentsSpawned: 1, refused: [] });
    });

    it('REFUSES out-of-scope repositories without touching GitHub', async () => {
        const { service, gateway, jobs, events, config } = setup(enabled);
        const outcome = await service.process(job, config, out([{ title: 'Hack other', repository: 'evil/other' }]));
        expect(gateway.createIssue).not.toHaveBeenCalled();
        expect(jobs.spawnSubAgent).not.toHaveBeenCalled();
        expect(outcome.refused[0].reason).toMatch(/outside the agent scope/);
        expect(events.record).toHaveBeenCalledWith('parent-1', 'agent.spawn_refused', expect.anything());
    });

    it('refuses everything when the policy disables sub-agents or issue creation', async () => {
        for (const policy of [null, { ...enabled, createSubAgents: false }, { ...enabled, createIssues: false }]) {
            const { service, gateway, config } = setup(policy);
            const outcome = await service.process(job, config, out([{ title: 'Whatever' }]));
            expect(gateway.createIssue).not.toHaveBeenCalled();
            expect(outcome.refused[0].reason).toMatch(/disabled/);
        }
    });

    it('reports the sub-agent limit from the jobs service instead of hiding it', async () => {
        const { service, config } = setup(enabled, { spawned: false, reason: 'sub-agent limit (2) reached' });
        const outcome = await service.process(job, config, out([{ title: 'Third one' }]));
        expect(outcome.subAgentsSpawned).toBe(0);
        expect(outcome.refused[0].reason).toContain('limit (2)');
    });

    it('enforces maxSubAgents BEFORE creating any issue (no orphan issues)', async () => {
        const { service, gateway, jobs, config } = setup({ ...enabled, maxSubAgents: 1 });
        const outcome = await service.process(job, config, out([{ title: 'First one' }, { title: 'Second one' }, { title: 'Third one' }]));
        expect(gateway.createIssue).toHaveBeenCalledTimes(1);
        expect(jobs.spawnSubAgent).toHaveBeenCalledTimes(1);
        expect(outcome.refused.map((r) => r.reason)).toEqual(['sub-agent limit (1) reached', 'sub-agent limit (1) reached']);
    });

    it('counts sub-agents that already exist for the parent', async () => {
        const { service, gateway, config } = setup({ ...enabled, maxSubAgents: 2 }, { spawned: true }, 2);
        await service.process(job, config, out([{ title: 'One more' }]));
        expect(gateway.createIssue).not.toHaveBeenCalled();
    });

    it('redacts secret-shaped strings before they reach a public issue', async () => {
        const { service, gateway, config } = setup(enabled);
        await service.process(job, config, out([{ title: 'Leak check', body: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 here' }]));
        const body = gateway.createIssue.mock.calls[0][1].body as string;
        expect(body).not.toContain('ghp_');
        expect(body).toContain('[redacted]');
    });

    it('survives a GitHub failure on one request and continues with the next', async () => {
        const { service, gateway, config } = setup(enabled);
        gateway.createIssue.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ number: 9, url: 'u' });
        const outcome = await service.process(job, config, out([{ title: 'First one' }, { title: 'Second one' }]));
        expect(outcome.issuesCreated).toBe(1);
        expect(outcome.refused).toHaveLength(1);
    });

    it('does nothing for output without a spawn block', async () => {
        const { service, gateway, config } = setup(enabled);
        expect(await service.process(job, config, 'plain summary')).toMatchObject({ requested: 0 });
        expect(gateway.createIssue).not.toHaveBeenCalled();
    });

    describe('across platforms (links)', () => {
        const withLinks = (allowed: boolean) => {
            const base = setup(enabled);
            const gateways: Record<string, { createIssue: ReturnType<typeof vi.fn>; formatRef: (s: string, n: number) => string }> = {
                github: base.gateway as never,
                jira: { createIssue: vi.fn(async () => ({ number: 12, url: 'https://jira/PROJ-12' })), formatRef: (s: string, n: number) => `${s}-${n}` },
            };
            const links = { allows: vi.fn(async (_subject: unknown, capability: string, target: { platform: string; scope: string }) => (allowed && capability === 'sub-issues' && target.platform === 'jira' && target.scope === 'PROJ' ? { name: 'tickets' } : null)) };
            const followUp = { childrenReport: vi.fn(async () => undefined) };
            const service = new AgentSpawnService(base.jobs as never, base.events as never, { for: (id: string) => gateways[id] } as never, links as never, followUp as never);
            return { ...base, service, jira: gateways.jira, links, followUp };
        };

        it('creates the issue on the linked platform and starts the sub-agent there, scope check bypassed only by the link', async () => {
            const { service, jira, gateway, jobs, config, followUp } = withLinks(true);
            const outcome = await service.process(job, config, out([{ title: 'Track it', platform: 'jira', repository: 'PROJ' }]));
            expect(jira.createIssue).toHaveBeenCalledWith('PROJ', expect.objectContaining({ title: 'Track it', body: expect.stringContaining('from acme/app#7') }), undefined);
            expect(gateway.createIssue).not.toHaveBeenCalled();
            expect(jobs.spawnSubAgent).toHaveBeenCalledWith(expect.objectContaining({ sourcePlugin: 'jira', viaLink: true, repositoryFullName: 'PROJ', issueNumber: 12 }));
            expect(outcome).toMatchObject({ issuesCreated: 1, subAgentsSpawned: 1 });
            expect(followUp.childrenReport).toHaveBeenCalledWith('parent-1');
        });

        it('REFUSES another platform or another project without a covering link, creating nothing anywhere', async () => {
            const noLink = withLinks(false);
            const refused = await noLink.service.process(job, noLink.config, out([{ title: 'Nope', platform: 'jira', repository: 'PROJ' }]));
            expect(noLink.jira.createIssue).not.toHaveBeenCalled();
            expect(refused.refused[0].reason).toMatch(/no platform link/);

            const wrongProject = withLinks(true);
            const other = await wrongProject.service.process(job, wrongProject.config, out([{ title: 'Elsewhere', platform: 'jira', repository: 'SECRET' }]));
            expect(wrongProject.jira.createIssue).not.toHaveBeenCalled();
            expect(other.refused).toHaveLength(1);
        });
    });
});
