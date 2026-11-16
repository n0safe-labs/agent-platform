import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentsService } from '@/modules/documents/documents.service';
import type { CreateAgentJobInput } from '@/modules/agent-jobs/services/agent-jobs.service';
import { changesetOrder, changesetPublication, changesetState, previewHealth, readinessVerdict, rollbackVerdict, securityFixChecklist, securityFixPrompt } from './delivery.logic';
import { ChangesetsService, PreviewEnvironmentsService, ReleaseReadinessService, RollbackVerificationService, SecurityFixesService } from './delivery.services';

class FakeRepository {
    rows: Array<Record<string, any>> = [];
    private sequence = 0;

    async list(kind?: string, scope?: string) {
        const current = new Map<string, Record<string, any>>();
        for (const row of this.rows) current.set(`${row.kind}\0${row.scope}\0${row.key}`, row);
        return [...current.values()].filter((row) => (!kind || row.kind === kind) && (!scope || row.scope === scope));
    }

    async find(kind: string, scope: string, key: string) {
        return this.rows.filter((row) => row.kind === kind && row.scope === scope && row.key === key).at(-1) ?? null;
    }

    async insert(values: Record<string, any>) {
        const row = { id: `00000000-0000-0000-0000-${String(++this.sequence).padStart(12, '0')}`, createdAt: new Date(), updatedAt: new Date(), ...values };
        this.rows.push(row);
        return row;
    }

    async remove(kind: string, scope: string, key: string) {
        const before = this.rows.length;
        this.rows = this.rows.filter((row) => !(row.kind === kind && row.scope === scope && row.key === key));
        return before - this.rows.length;
    }

    async nextVersion(kind: string, scope: string, key: string) {
        const rows = this.rows.filter((row) => row.kind === kind && row.scope === scope && row.key === key);
        return Math.max(0, ...rows.map((row) => row.version)) + 1;
    }
}

const documents = () => new DocumentsService(new FakeRepository() as never);
const registry = { defaultPlatformId: vi.fn(async () => 'github') } as never;
const createdJobs: CreateAgentJobInput[] = [];
const jobs = () =>
    ({
        createJob: vi.fn(async (input: CreateAgentJobInput) => {
            createdJobs.push(input);
            return { job: { id: `job-${createdJobs.length}` }, created: true };
        }),
    }) as never;

const alert = { title: 'Prototype pollution in lodash', severity: 'high' as const, description: 'A crafted object reaches merge.', remediation: 'Upgrade to 4.17.21.', advisory: 'GHSA-1', path: 'package.json', url: null };

const github = (overrides: Record<string, unknown> = {}) =>
    ({
        alert: vi.fn(async () => alert),
        checks: vi.fn(async () => [] as Array<{ name: string; status: string; url: string | null; summary: string | null }>),
        approvals: vi.fn(async () => ({ approved: 0, reviewers: [], changesRequested: [] })),
        pullRequestHead: vi.fn(async () => ({ sha: 'sha-1', url: 'https://github.com/acme/app/pull/7', baseRef: 'main' })),
        previewUrl: vi.fn(async () => null),
        ...overrides,
    }) as never;

afterEach(() => {
    vi.unstubAllGlobals();
    createdJobs.length = 0;
});

describe('security fixes', () => {
    it('puts the alert and its checklist in the job, and dedupes per alert', async () => {
        const store = documents();
        const service = new SecurityFixesService(store, jobs(), github(), registry);
        const input = { repository: 'acme/app', alertSource: 'dependabot' as const, alertNumber: 12, preview: false };

        const first = await service.create(input, 'ada');
        const second = await service.create(input, 'ada');

        expect(first.created).toBe(true);
        expect(second.created).toBe(false);
        expect(createdJobs).toHaveLength(1);
        expect(createdJobs[0].idempotencyKey).toBe('security-fix:acme/app:dependabot:12');
        expect(createdJobs[0].prompt).toContain('GHSA-1');
        expect(createdJobs[0].prompt).toContain(securityFixChecklist('dependabot', 'high')[0]);
        expect(first.fix.checklist).toHaveLength(securityFixChecklist('dependabot', 'high').length);
        expect(second.fix.jobId).toBe(first.fix.jobId);
    });

    it('previews without creating a job', async () => {
        const service = new SecurityFixesService(documents(), jobs(), github(), registry);
        const result = await service.create({ repository: 'acme/app', alertSource: 'code_scanning', alertNumber: 3, preview: true, alert }, 'ada');
        expect(result.created).toBe(false);
        expect(createdJobs).toHaveLength(0);
        expect(result.fix.jobId).toBeNull();
    });

    it('quotes the advisory for a high severity alert and asks for revocation for a secret', () => {
        expect(securityFixPrompt({ repository: 'acme/app', source: 'dependabot', number: 1, title: 't', severity: 'high', description: 'd', remediation: 'r' })).toContain('advisory');
        expect(securityFixChecklist('secret_scanning', 'high')[0]).toContain('revoked and rotated');
    });
});

describe('release readiness', () => {
    const suiteRun = { key: 'run-1', suiteKey: 'smoke', jobId: 'job-1', updatedAt: '2026-01-01T00:00:00.000Z', summary: { score: 0.95, failed: 0, passed: 19, total: 20 } };
    const base = { repository: 'acme/app', pullRequest: 7, minEvalScore: 0.8, requiredChecks: [], minApprovals: 1, incidents: [], scope: 'acme' };

    it('blocks when a check fails even though evals and approvals pass', async () => {
        const service = new ReleaseReadinessService(documents(), github({ checks: vi.fn(async () => [{ name: 'test', status: 'failure', url: null, summary: null }]), approvals: vi.fn(async () => ({ approved: 2, reviewers: ['ada'], changesRequested: [] })) }), { listRuns: vi.fn(async () => [suiteRun]) } as never);
        const report = await service.evaluate({ ...base, suiteKey: 'smoke' });
        expect(report.verdict).toBe('block');
        expect(report.checks.find((check) => check.id === 'checks')?.detail).toContain('test');
        expect(report.checks.find((check) => check.id === 'evaluations')?.status).toBe('pass');
        expect(report.id).not.toBe('');
    });

    it('passes with a good suite, green checks, an approval and no incident', async () => {
        const service = new ReleaseReadinessService(documents(), github({ checks: vi.fn(async () => [{ name: 'test', status: 'success', url: null, summary: null }]), approvals: vi.fn(async () => ({ approved: 1, reviewers: ['ada'], changesRequested: [] })) }), { listRuns: vi.fn(async () => [suiteRun]) } as never);
        const report = await service.evaluate({ ...base, suiteKey: 'smoke' });
        expect(report.verdict).toBe('pass');
    });

    it('an open incident blocks, and a missing suite blocks', async () => {
        const service = new ReleaseReadinessService(documents(), github(), { listRuns: vi.fn(async () => []) } as never);
        expect(readinessVerdict([{ id: 'incidents', label: 'Incidents', status: 'block', detail: 'x', evidence: null }])).toBe('block');
        const report = await service.evaluate({ ...base, suiteKey: 'smoke', incidents: [{ id: 'inc-1', title: 'Checkout down', severity: 'critical' }] });
        expect(report.checks.find((check) => check.id === 'incidents')?.status).toBe('block');
        expect(report.checks.find((check) => check.id === 'evaluations')?.status).toBe('block');
    });
});

describe('preview environments', () => {
    const environments = () => ({ list: vi.fn(async () => []), create: vi.fn(async (input: Record<string, unknown>) => ({ id: 'env-1', ...input })), update: vi.fn(async () => null) }) as never;

    it('registers the preview as an environment and probes it', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
        const store = documents();
        const service = new PreviewEnvironmentsService(store, environments(), github(), registry);
        const attached = await service.attach({ repository: 'acme/app', pullRequest: 7, url: 'https://pr-7.preview.example.com', jobId: undefined, resolve: false }, 'ada');
        expect(attached.environmentId).toBe('env-1');
        expect(attached.health).toBe('unknown');

        const checked = await service.check(attached.id);
        expect(checked.health).toBe('healthy');
        expect(checked.checkedAt).not.toBeNull();
    });

    it('resolves the URL from the deployment when none is given', async () => {
        const service = new PreviewEnvironmentsService(documents(), environments(), github({ previewUrl: vi.fn(async () => ({ url: 'https://pr-7.preview.example.com', environment: 'preview' })) }), registry);
        const attached = await service.attach({ repository: 'acme/app', pullRequest: 7, resolve: true }, 'ada');
        expect(attached.url).toBe('https://pr-7.preview.example.com');
        expect(attached.ref).toBe('sha-1');
    });

    it('refuses a URL that is not on the public internet instead of proxying it', async () => {
        const service = new PreviewEnvironmentsService(documents(), environments(), github(), registry);
        const attached = await service.attach({ repository: 'acme/app', pullRequest: 7, url: 'http://localhost:3000' }, 'ada');
        const checked = await service.check(attached.id);
        expect(checked.health).toBe('unsafe');
        expect(previewHealth(500).health).toBe('unreachable');
    });
});

describe('rollback verification', () => {
    it('is a validated plan without an environment, and a job with one', async () => {
        const store = documents();
        const service = new RollbackVerificationService(store, jobs(), registry);
        const planned = await service.plan({ repository: 'acme/app', fromVersion: 'v2', toVersion: 'v1' }, 'ada');
        expect(planned.jobId).toBeNull();
        expect(planned.steps).toHaveLength(6);
        expect(planned.steps[2].name).toBe('Roll back');

        const rehearsed = await service.plan({ repository: 'acme/app', environment: 'staging' }, 'ada');
        expect(rehearsed.jobId).not.toBeNull();
        expect(createdJobs[0].prompt).toContain('never touch production');
    });

    it('a failed assertion blocks the report', async () => {
        const service = new RollbackVerificationService(documents(), jobs(), registry);
        const planned = await service.plan({ repository: 'acme/app', environment: 'staging' }, 'ada');
        const passed = await service.report(planned.id, [
            { name: 'health', status: 'pass', detail: 'ok' },
            { name: 'traffic', status: 'pass', detail: '100% v1' },
        ]);
        expect(passed.verdict).toBe('pass');
        const failed = await service.report(planned.id, [{ name: 'traffic', status: 'fail', detail: '5xx spike' }]);
        expect(failed.verdict).toBe('block');
        expect(rollbackVerdict([{ status: 'skipped' }])).toBe('block');
    });
});

describe('multi-repo changesets', () => {
    it('orders repositories by dependency and refuses a cycle', () => {
        const ordered = changesetOrder([
            { repository: 'acme/web', dependsOn: ['acme/api'] },
            { repository: 'acme/api', dependsOn: [] },
            { repository: 'acme/docs', dependsOn: ['acme/web'] },
        ]);
        expect(ordered.map((entry) => entry.repository)).toEqual(['acme/api', 'acme/web', 'acme/docs']);
        expect(() => changesetOrder([{ repository: 'a/b', dependsOn: ['c/d'] }])).toThrow(/not in this changeset/);
        expect(() =>
            changesetOrder([
                { repository: 'a/b', dependsOn: ['b/c'] },
                { repository: 'b/c', dependsOn: ['a/b'] },
            ]),
        ).toThrow(/cycle/);
    });

    it('blocks the repositories that depend on a failure, and reports a partial changeset', async () => {
        const service = new ChangesetsService(documents(), jobs(), registry);
        const proposed = await service.propose(
            {
                title: 'Rename the API field',
                summary: 'Rename in the API, the client and the docs.',
                repositories: [
                    { repository: 'acme/api', instruction: 'Rename it', dependsOn: [] },
                    { repository: 'acme/web', instruction: 'Use the new name', dependsOn: ['acme/api'] },
                    { repository: 'acme/docs', instruction: 'Document it', dependsOn: ['acme/api'] },
                ],
            },
            'ada',
        );
        expect(proposed.repositories.map((entry) => entry.order)).toEqual([1, 2, 3]);
        expect(createdJobs[0].prompt).toContain('1. acme/api');

        const failed = await service.publish({ id: proposed.id, repository: 'acme/api', status: 'failed', error: 'conflict' });
        expect(failed.state).toBe('failed');
        expect(failed.repositories[1].status).toBe('blocked');
        expect(failed.repositories[2].status).toBe('blocked');
        await expect(service.publish({ id: proposed.id, repository: 'acme/web', status: 'published' })).rejects.toThrow(/blocked/);

        const mixed: Array<'pending' | 'published' | 'failed' | 'skipped'> = ['published', 'failed', 'skipped'];
        expect(changesetState(mixed)).toBe('partial');
        expect(changesetState(['published', 'published', 'published'])).toBe('published');
        expect(changesetPublication([
            { repository: 'a/b', dependsOn: [], status: 'failed' },
            { repository: 'b/c', dependsOn: ['a/b'], status: 'pending' },
        ])).toEqual(['failed', 'blocked']);
    });
});
