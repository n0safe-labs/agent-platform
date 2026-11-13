import { beforeEach, describe, expect, it } from 'vitest';
import { CiFollowUpService, type CiCompletedEvent } from './ci-followup.service';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BRANCH = 'agent/issue-7/root';
const event = (over: Partial<CiCompletedEvent> = {}): CiCompletedEvent => ({
    type: 'ci_completed',
    deliveryId: 'd1',
    repository: 'acme/app',
    branch: BRANCH,
    headSha: 'abcdef1234567890',
    conclusion: 'failure',
    prNumbers: [12],
    url: 'https://ci/run',
    source: 'check_suite',
    ...over,
});

let rows: Row[];
let settingValues: Record<string, unknown>;
let created: Row[];
let recorded: Array<{ jobId: string; type: string; payload?: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
let comments: Array<{ scope: string; number: number; marker: string; body: string; kind?: string }>;
let openPr: boolean;
let checks: any; // eslint-disable-line @typescript-eslint/no-explicit-any
let service: CiFollowUpService;

const row = (over: Row): Row => ({
    id: 'root', trigger: 'mention', state: 'SUCCEEDED', parentJobId: null, branchName: BRANCH, pullRequestUrl: 'https://github.com/acme/app/pull/12',
    repositoryFullName: 'acme/app', sourcePlugin: 'github', sourceScope: 'acme/app', codePlugin: 'github', issueNumber: 7, issueTitle: 'Bug', issueUrl: 'u',
    agentProvider: 'p', agentModel: 'm', policySnapshot: { x: 1 }, timeoutSeconds: 600, targetType: 'issue', createdAt: new Date(1), ...over,
});

beforeEach(() => {
    rows = [row({})];
    settingValues = { 'agents.ciFollowUp': true, 'agents.ciFollowUpRounds': 2 };
    created = [];
    recorded = [];
    comments = [];
    openPr = true;
    checks = { ref: 'abcdef', state: 'failure', items: [{ name: 'test', status: 'failure', url: 'https://ci/t', summary: 'expected 1 to be 2' }, { name: 'lint', status: 'success', url: null, summary: null }] };
    const repo = {
        findByBranch: async (_repo: string, branch: string) => rows.filter((r) => r.branchName === branch).sort((a, b) => b.createdAt - a.createdAt),
        findById: async (id: string) => rows.find((r) => r.id === id) ?? null,
        listChildren: async (id: string) => rows.filter((r) => r.parentJobId === id),
    };
    const jobs = {
        createJob: async (input: Row) => {
            if (created.some((c) => c.idempotencyKey === input.idempotencyKey)) return { job: created.find((c) => c.idempotencyKey === input.idempotencyKey)!, created: false };
            const job = { ...input, id: `fix-${created.length + 1}` };
            created.push(job);
            return { job, created: true };
        },
    };
    const events = { record: async (jobId: string, type: string, input: Row = {}) => void recorded.push({ jobId, type, payload: input.payload }) };
    const settings = { getValue: async (key: string) => settingValues[key] };
    const code = { for: () => ({ findOpenPullRequest: async () => (openPr ? { number: 12, url: 'u' } : null) }) };
    const work = { for: () => ({ upsertComment: async (scope: string, number: number, marker: string, body: string, _hint: unknown, kind?: string) => void comments.push({ scope, number, marker, body, kind }) }) };
    const insights = { checksFor: async () => { if (checks instanceof Error) throw checks; return checks; } };
    service = new CiFollowUpService(repo as never, jobs as never, events as never, settings as never, code as never, work as never, insights as never);
});

const skippedCodes = () => recorded.filter((r) => r.type === 'ci.followup_skipped').map((r) => r.payload.code);

describe('CiFollowUpService.onCompleted', () => {
    it('starts a ci_fix continuation of the branch owner with the failing checks, and records it on the parent', async () => {
        const outcome = await service.onCompleted(event());
        expect(outcome).toEqual({ handled: true, jobId: 'fix-1' });
        expect(created[0]).toMatchObject({
            trigger: 'ci_fix', role: 'issue_solver', parentJobId: 'root', baseRef: BRANCH, repositoryFullName: 'acme/app', sourceScope: 'acme/app', issueNumber: 7, codePlugin: 'github', idempotencyKey: 'ci_fix:root:1',
        });
        expect(created[0].triggerRequest).toContain('round 1 of 2');
        expect(created[0].triggerRequest).toContain('- test: expected 1 to be 2 (https://ci/t)');
        expect(created[0].triggerRequest).not.toContain('- lint');
        expect(recorded).toEqual([{ jobId: 'root', type: 'ci.followup_started', payload: expect.objectContaining({ round: 1, max: 2, jobId: 'fix-1', checks: ['test'] }) }]);
    });

    it('continues with the event alone when the checks cannot be read', async () => {
        checks = new Error('boom');
        await service.onCompleted(event({ name: 'CI' }));
        expect(created[0].triggerRequest).toContain('- CI (https://ci/run)');
    });

    it('does nothing for branches that are not the agent\'s, unknown branches, and unfinished or good outcomes', async () => {
        expect(await service.onCompleted(event({ branch: 'feature/x' }))).toMatchObject({ handled: false });
        expect(await service.onCompleted(event({ branch: 'agent/issue-9/none' }))).toMatchObject({ handled: false });
        expect(await service.onCompleted(event({ conclusion: 'success' }))).toMatchObject({ handled: true });
        expect(created).toHaveLength(0);
        expect(recorded).toHaveLength(0);
    });

    it('says why nothing happened when the setting is off', async () => {
        settingValues['agents.ciFollowUp'] = false;
        expect(await service.onCompleted(event())).toMatchObject({ handled: true, reason: expect.stringContaining('off') });
        expect(created).toHaveLength(0);
        expect(skippedCodes()).toEqual(['disabled']);
    });

    it('skips when the pull request is closed (event without PRs and none found)', async () => {
        openPr = false;
        await service.onCompleted(event({ prNumbers: [] }));
        expect(skippedCodes()).toEqual(['pr_closed']);
        openPr = true;
        await service.onCompleted(event({ prNumbers: [] }), Date.now() + 10 * 60_000);
        expect(created).toHaveLength(1);
    });

    it('counts rounds per pull request across the chain and stops at the limit with ONE comment on the pull request', async () => {
        rows.push(row({ id: 'r1', trigger: 'ci_fix', parentJobId: 'root', createdAt: new Date(2) }), row({ id: 'r2', trigger: 'ci_fix', parentJobId: 'r1', createdAt: new Date(3) }));
        // The event arrives for the chain's newest job's branch: same root, two rounds spent of two.
        const first = await service.onCompleted(event());
        const second = await service.onCompleted(event());
        expect(first).toMatchObject({ handled: true });
        expect(created).toHaveLength(0);
        expect(skippedCodes()).toEqual(['rounds_exhausted', 'rounds_exhausted']);
        expect(comments).toHaveLength(2); // the same marker: the host edits one comment, it is never a second one
        expect(new Set(comments.map((c) => c.marker)).size).toBe(1);
        expect(comments[0]).toMatchObject({ scope: 'acme/app', number: 12, kind: 'pull_request' });
        expect(comments[0].body).toContain('stopped after 2 follow-up rounds');
        expect(comments[0].body).toContain('- test: expected 1 to be 2');
        // owner of the branch is the newest recording job, but rounds are counted from the root
        void second;
    });

    it('does not start while a job of the chain is active, and does not comment then', async () => {
        rows.push(row({ id: 'r1', trigger: 'ci_fix', parentJobId: 'root', state: 'RUNNING', createdAt: new Date(2) }));
        await service.onCompleted(event());
        expect(skippedCodes()).toEqual(['job_active']);
        expect(comments).toHaveLength(0);
    });

    it('debounces deliveries for the same branch for two minutes, then follows up again as round 2 (another delivery for the same round never duplicates)', async () => {
        const t0 = 5_000_000;
        await service.onCompleted(event(), t0);
        await service.onCompleted(event({ deliveryId: 'd2', source: 'workflow_run' }), t0 + 60_000);
        expect(created).toHaveLength(1);
        expect(skippedCodes()).toEqual(['debounced']);
        rows.push(row({ id: 'fix-1', trigger: 'ci_fix', parentJobId: 'root', branchName: BRANCH, createdAt: new Date(2) }));
        await service.onCompleted(event({ deliveryId: 'd3' }), t0 + 130_000);
        expect(created.map((c) => c.idempotencyKey)).toEqual(['ci_fix:root:1', 'ci_fix:root:2']);
        expect(created[1]).toMatchObject({ parentJobId: 'fix-1'.length ? 'fix-1' : '' });
    });

    it('walks to the root of the chain from a job that is itself a follow-up', async () => {
        rows = [row({ id: 'root', branchName: null }), row({ id: 'r1', trigger: 'ci_fix', parentJobId: 'root', branchName: BRANCH, createdAt: new Date(2) })];
        await service.onCompleted(event());
        expect(created[0]).toMatchObject({ idempotencyKey: 'ci_fix:root:2', parentJobId: 'r1' });
    });

    it('never throws: a store failure becomes a handled, explained outcome', async () => {
        (service as never as { jobsRepository: { findByBranch: () => Promise<never> } }).jobsRepository.findByBranch = async () => { throw new Error('db down'); };
        expect(await service.onCompleted(event())).toMatchObject({ handled: true, reason: expect.stringContaining('db down') });
    });
});
