import { describe, expect, it, vi } from 'vitest';
import type { AgentJob } from '@/config/drizzle/schema';
import type { DocumentView } from '@agent-platform/api-contracts/modules/documents';
import type { AutomationConfig, AutomationEvent, AutomationRun } from '@agent-platform/api-contracts/modules/automations';
import { AutomationsRunner } from './automations.runner';
import { normaliseAutomation } from './utils/automation-rules';

const config = (over: Partial<AutomationConfig> = {}): AutomationConfig =>
    normaliseAutomation({
        name: 'Rule',
        trigger: 'job.failed',
        action: { kind: 'action', id: 'investigate_failure', variables: {} },
        ...over,
    });

const definition = (over: Partial<AutomationConfig> = {}, createdAt = '2024-05-01T00:00:00Z') => ({
    document: { key: 'rule', createdAt, version: 1 } as unknown as DocumentView,
    config: config(over),
});

const job = (id: string, finishedAt: Date, state: AgentJob['state'] = 'FAILED'): AgentJob =>
    ({
        id,
        state,
        sourcePlugin: 'github',
        sourceScope: 'acme/app',
        repositoryFullName: 'acme/app',
        role: 'issue_solver',
        issueTitle: `Job ${id}`,
        finishedAt,
        updatedAt: finishedAt,
    }) as unknown as AgentJob;

function build(definitions: ReturnType<typeof definition>[], history: AutomationRun[] = [], jobsByState: Record<string, AgentJob[]> = {}) {
    const automations = {
        definitions: vi.fn(async () => definitions),
        runHistory: vi.fn(async () => history),
        ingest: vi.fn(async (_event: AutomationEvent, _at?: Date) => [] as AutomationRun[]),
    };
    const jobs = { list: vi.fn(async ({ state }: { state: string }) => ({ jobs: jobsByState[state] ?? [], total: 0 })) };
    return { runner: new AutomationsRunner(automations as never, jobs as never), automations, jobs };
}

describe('AutomationsRunner', () => {
    it('scans only the terminal states its rules listen for', async () => {
        const at = new Date('2024-05-01T10:00:00Z');
        const recent = job('recent', new Date('2024-05-01T09:59:00Z'));
        const old = job('old', new Date('2024-05-01T08:00:00Z'));
        const b = build([definition({ trigger: 'job.failed' })], [], { FAILED: [recent, old] });
        await b.runner.tick(at);
        expect(b.jobs.list.mock.calls.map(([input]) => (input as { state: string }).state)).toEqual(['FAILED', 'TIMED_OUT']);
        expect(b.automations.ingest).toHaveBeenCalledTimes(1);
        expect(b.automations.ingest.mock.calls[0][0]).toMatchObject({ trigger: 'job.failed', subject: { id: 'recent', project: 'github:acme/app' } });
    });

    it('does not scan jobs when no rule listens for them', async () => {
        const b = build([definition({ trigger: 'schedule', schedule: { cron: '0 * * * *', timezone: 'UTC' } })]);
        await b.runner.tick(new Date('2024-05-01T00:30:00Z'));
        expect(b.jobs.list).not.toHaveBeenCalled();
        expect(b.automations.ingest).not.toHaveBeenCalled();
    });

    it('fires a schedule once its computed slot is due, keyed by that slot', async () => {
        const b = build([definition({ trigger: 'schedule', schedule: { cron: '0 * * * *', timezone: 'UTC' } })]);
        await b.runner.tick(new Date('2024-05-01T01:00:30Z'));
        expect(b.automations.ingest).toHaveBeenCalledWith(
            expect.objectContaining({ trigger: 'schedule', subject: expect.objectContaining({ id: 'rule:schedule', revision: '2024-05-01T01:00:00.000Z' }) }),
            new Date('2024-05-01T01:00:30Z'),
        );
    });

    it('uses the last real run as the schedule cursor', async () => {
        const last = { automationId: 'rule', status: 'ran', dryRun: false, at: '2024-05-01T01:00:00.000Z' } as unknown as AutomationRun;
        const b = build([definition({ trigger: 'schedule', schedule: { cron: '0 * * * *', timezone: 'UTC' } })], [last]);
        await b.runner.tick(new Date('2024-05-01T01:30:00Z'));
        expect(b.automations.ingest).not.toHaveBeenCalled();
        await b.runner.tick(new Date('2024-05-01T02:00:10Z'));
        expect(b.automations.ingest).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.objectContaining({ revision: '2024-05-01T02:00:00.000Z' }) }), expect.any(Date));
    });

    it('swallows a failed tick and keeps the runner usable', async () => {
        const b = build([definition({ trigger: 'job.failed' })], [], { FAILED: [job('after-recovery', new Date('2024-05-01T10:00:30Z'))] });
        b.automations.definitions.mockRejectedValueOnce(new Error('db down'));
        await expect(b.runner.tick(new Date('2024-05-01T10:00:00Z'))).resolves.toBeUndefined();
        await b.runner.tick(new Date('2024-05-01T10:01:00Z'));
        expect(b.automations.ingest).toHaveBeenCalled();
    });
});
