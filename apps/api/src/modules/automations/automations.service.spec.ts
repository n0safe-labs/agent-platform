import { describe, expect, it, vi } from 'vitest';
import type { AgentJob } from '@/config/drizzle/schema';
import type { DocumentView } from '@agent-platform/api-contracts/modules/documents';
import type { AutomationEvent, AutomationFilters, AutomationInput } from '@agent-platform/api-contracts/modules/automations';
import { AutomationsService } from './automations.service';

const PLAYBOOK_ID = '11111111-1111-4111-8111-111111111111';

function build() {
    const store: DocumentView[] = [];
    const documents = {
        put: vi.fn(async (kind: string, scope: string, key: string, data: Record<string, unknown>) => {
            const version = Math.max(0, ...store.filter((doc) => doc.kind === kind && doc.scope === scope && doc.key === key).map((doc) => doc.version)) + 1;
            const stamp = new Date(Date.now() + store.length).toISOString();
            const document: DocumentView = { id: `${key}-${version}`, kind, scope, key, version, data: JSON.parse(JSON.stringify(data)), createdBy: 'tester', createdAt: stamp, updatedAt: stamp };
            store.push(document);
            return document;
        }),
        list: vi.fn(async (kind?: string, scope?: string) => {
            const seen = new Set<string>();
            return store
                .filter((doc) => doc.kind === kind && (!scope || doc.scope === scope))
                .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
                .filter((doc) => (seen.has(doc.key) ? false : (seen.add(doc.key), true)));
        }),
        remove: vi.fn(async (kind: string, scope: string, key: string) => {
            const before = store.length;
            for (let index = store.length - 1; index >= 0; index -= 1) {
                const doc = store[index];
                if (doc.kind === kind && doc.scope === scope && doc.key === key) store.splice(index, 1);
            }
            return before - store.length;
        }),
    };
    const actions = { run: vi.fn(async () => ({ action: 'investigate_failure' as const, jobId: 'job-9', jobIds: ['job-9'], created: true })) };
    const playbooks = { run: vi.fn(async () => ({ jobId: 'job-8', created: true })) };
    const jobs = { list: vi.fn(async (): Promise<{ jobs: AgentJob[]; total: number }> => ({ jobs: [], total: 0 })) };
    const service = new AutomationsService(documents as never, actions as never, playbooks as never, jobs as never);
    return { service, documents, actions, playbooks, jobs, store };
}

const input = (over: Partial<Omit<AutomationInput, 'filters'>> & { filters?: Partial<AutomationFilters> } = {}): AutomationInput =>
    ({
        name: 'Investigate failures',
        trigger: 'job.failed',
        action: { kind: 'action', id: 'investigate_failure', variables: {} },
        ...over,
        filters: over.filters ? { project: null, repository: null, role: null, labels: [], conclusion: null, ...over.filters } : undefined,
    }) as AutomationInput;

const event = (over: Partial<AutomationEvent['subject']> = {}, trigger: AutomationEvent['trigger'] = 'job.failed'): AutomationEvent => ({
    trigger,
    subject: {
        kind: trigger.startsWith('job') ? 'job' : 'issue',
        id: 'job-1',
        revision: 'FAILED:2024-05-01T10:00:00.000Z',
        project: 'github:acme/app',
        repository: 'acme/app',
        role: 'issue_solver',
        labels: [],
        conclusion: 'failure',
        url: null,
        title: null,
        ...over,
    },
});

const NOW = new Date('2024-05-01T10:00:00Z');

describe('CRUD', () => {
    it('stores a versioned automation document and lists it', async () => {
        const { service, documents } = build();
        const created = await service.create(input({ id: 'rule' }));
        expect(created).toMatchObject({ id: 'rule', version: 1, enabled: true, caps: { perDay: 20 }, lastRun: null });
        expect(documents.put).toHaveBeenCalledWith('automation', 'global', 'rule', expect.objectContaining({ name: 'Investigate failures', trigger: 'job.failed' }));

        const updated = await service.update('rule', { name: 'Renamed', dryRun: true });
        expect(updated).toMatchObject({ id: 'rule', version: 2, name: 'Renamed', dryRun: true });
        expect((await service.list())[0]).toMatchObject({ id: 'rule', version: 2, name: 'Renamed' });
    });

    it('derives a free id from the name and refuses unknown ids', async () => {
        const { service } = build();
        expect((await service.create(input())).id).toBe('investigate-failures');
        await expect(service.get('missing')).rejects.toThrow(/No automation/);
        await expect(service.update('missing', { name: 'x' })).rejects.toThrow(/No automation/);
    });

    it('validates the schedule trigger', async () => {
        const { service } = build();
        await expect(service.create(input({ trigger: 'schedule' }))).rejects.toThrow(/cron/);
        await expect(service.create(input({ trigger: 'schedule', filters: { project: 'github:acme/app' }, schedule: { cron: '*/2 * * * *', timezone: 'UTC' } }))).rejects.toThrow(/minimum/);
        await expect(service.create(input({ trigger: 'schedule', schedule: { cron: '0 * * * *', timezone: 'UTC' } }))).rejects.toThrow(/project/);
        expect((await service.create(input({ id: 'hourly', trigger: 'schedule', filters: { project: 'github:acme/app' }, schedule: { cron: '0 * * * *', timezone: 'UTC' } }))).id).toBe('hourly');
    });

    it('removes every version', async () => {
        const { service, store } = build();
        await service.create(input({ id: 'rule' }));
        await service.update('rule', { name: 'Two' });
        expect(await service.remove('rule')).toBe(true);
        expect(store.filter((doc) => doc.kind === 'automation')).toHaveLength(0);
        expect(await service.remove('rule')).toBe(false);
    });
});

describe('evaluate', () => {
    it('dispatches the action and records a run', async () => {
        const { service, actions } = build();
        await service.create(input({ id: 'rule' }));
        const [run] = await service.evaluate(event(), NOW);
        expect(run).toMatchObject({ automationId: 'rule', status: 'ran', jobId: 'job-9', dryRun: false, trigger: 'job.failed' });
        expect(run?.links.job).toBe('/jobs/job-9');
        expect(actions.run).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'investigate_failure', project: 'github:acme/app', repository: 'acme/app', job: 'job-1' }),
            'automation:rule',
        );
    });

    it('dedupes by rule + subject revision', async () => {
        const { service, actions } = build();
        await service.create(input({ id: 'rule' }));
        await service.evaluate(event(), NOW);
        const [second] = await service.evaluate(event(), new Date('2024-05-01T11:00:00Z'));
        expect(second).toMatchObject({ status: 'skipped' });
        expect(second?.message).toContain('already handled');
        expect(actions.run).toHaveBeenCalledTimes(1);
    });

    it('enforces the daily cap across subjects on the same UTC day', async () => {
        const { service, actions } = build();
        await service.create(input({ id: 'rule', caps: { perDay: 1 } }));
        await service.evaluate(event(), NOW);
        const [second] = await service.evaluate(event({ id: 'job-2', revision: 'FAILED:2024-05-01T11:00:00.000Z' }), new Date('2024-05-01T11:00:00Z'));
        expect(second).toMatchObject({ status: 'skipped' });
        expect(second?.message).toContain('daily cap');
        expect(actions.run).toHaveBeenCalledTimes(1);
    });

    it('does not dispatch a rule configured as dry run', async () => {
        const { service, actions } = build();
        await service.create(input({ id: 'rule', dryRun: true }));
        const [run] = await service.evaluate(event(), NOW);
        expect(run).toMatchObject({ status: 'matched', dryRun: true });
        expect(actions.run).not.toHaveBeenCalled();
    });

    it('skips rules whose filters do not match', async () => {
        const { service, actions } = build();
        await service.create(input({ id: 'rule', filters: { repository: 'other/repo' } }));
        const [run] = await service.evaluate(event(), NOW);
        expect(run).toMatchObject({ status: 'skipped' });
        expect(run?.message).toContain('repository');
        expect(actions.run).not.toHaveBeenCalled();
    });

    it('dispatches a playbook with the event repository as a variable', async () => {
        const { service, playbooks } = build();
        await service.create(input({ id: 'rule', trigger: 'issue.opened', action: { kind: 'playbook', id: PLAYBOOK_ID, variables: { focus: 'auth' } } }));
        const [run] = await service.evaluate(event({ id: 'github:acme/app#4', kind: 'issue' }, 'issue.opened'), NOW);
        expect(run).toMatchObject({ status: 'ran', jobId: 'job-8' });
        expect(playbooks.run).toHaveBeenCalledWith({ playbookId: PLAYBOOK_ID, variables: { focus: 'auth', repository: 'acme/app' }, actor: 'automation:rule' });
    });

    it('records a failure instead of throwing', async () => {
        const { service, actions } = build();
        actions.run.mockRejectedValueOnce(new Error('no failed job'));
        await service.create(input({ id: 'rule' }));
        const [run] = await service.evaluate(event(), NOW);
        expect(run).toMatchObject({ status: 'failed', message: 'Failed: no failed job' });
    });

    it('dedupes a revision that already failed instead of retrying it every tick', async () => {
        const { service, actions } = build();
        actions.run.mockRejectedValueOnce(new Error('no failed job'));
        await service.create(input({ id: 'rule' }));
        await service.evaluate(event(), NOW);
        const [second] = await service.evaluate(event(), new Date('2024-05-01T10:01:00Z'));
        expect(second).toMatchObject({ status: 'skipped' });
        expect(actions.run).toHaveBeenCalledTimes(1);
    });

    it('ingest never throws when the document store fails', async () => {
        const { service, documents } = build();
        documents.list.mockRejectedValueOnce(new Error('db down'));
        await expect(service.ingest(event(), NOW)).resolves.toEqual([]);
    });
});

describe('dry run', () => {
    it('records matched without dispatching or counting against the cap', async () => {
        const { service, actions, store } = build();
        await service.create(input({ id: 'rule' }));
        const result = await service.dryRun('rule', event(), NOW);
        expect(result.run).toMatchObject({ status: 'matched', dryRun: true });
        expect(result.message).toContain('would run');
        expect(actions.run).not.toHaveBeenCalled();
        expect(store.filter((doc) => doc.kind === 'automation-run')).toHaveLength(1);
    });

    it('reports a filter miss and a duplicate without dispatching', async () => {
        const { service, actions } = build();
        await service.create(input({ id: 'rule', filters: { role: 'investigator' } }));
        expect((await service.dryRun('rule', event(), NOW)).run).toMatchObject({ status: 'skipped' });
        expect((await service.dryRun('rule', event(), NOW)).message).toContain('role');
        expect(actions.run).not.toHaveBeenCalled();
    });

    it('uses the latest matching job when no event is given', async () => {
        const { service, jobs, actions } = build();
        jobs.list.mockResolvedValueOnce({
            jobs: [
                {
                    id: 'job-1',
                    state: 'FAILED',
                    sourcePlugin: 'github',
                    sourceScope: 'acme/app',
                    repositoryFullName: 'acme/app',
                    role: 'issue_solver',
                    issueTitle: 'Fix it',
                    finishedAt: NOW,
                    updatedAt: NOW,
                } as unknown as AgentJob,
            ],
            total: 1,
        });
        await service.create(input({ id: 'rule' }));
        const result = await service.dryRun('rule', undefined, NOW);
        expect(result.run).toMatchObject({ status: 'matched', subjectId: 'job-1' });
        expect(actions.run).not.toHaveBeenCalled();
    });

    it('explains when there is no sample event', async () => {
        const { service } = build();
        await service.create(input({ id: 'rule', trigger: 'ci.completed', filters: { repository: 'acme/app' }, action: { kind: 'action', id: 'run_tests', variables: {} } }));
        const result = await service.dryRun('rule', undefined, NOW);
        expect(result.run).toBeNull();
        expect(result.message).toContain('No recent event');
    });
});
