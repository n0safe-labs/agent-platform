import { describe, expect, it } from 'vitest';
import type { ReleaseJob } from '@/lib/releases';
import type { Changeset, Preview, ReadinessReport } from './api';
import { BOARD_META, buildBoard, cardsByColumn, countByColumn, jobDuration, trainColumn } from './board-model';

const job = (overrides: Partial<ReleaseJob> = {}): ReleaseJob => ({
    id: 'job-1',
    state: 'SUCCEEDED',
    role: 'issue_solver',
    trigger: 'manual',
    repositoryFullName: 'acme/api',
    sourceRef: 'acme/api#1',
    issueNumber: 1,
    issueTitle: 'Ship checkout',
    baseRef: 'main',
    branchName: 'release/1.4.0',
    pullRequestUrl: null,
    agentModel: 'model',
    failureKind: null,
    failureMessage: null,
    createdAt: '2026-11-15T10:00:00.000Z',
    startedAt: '2026-11-15T10:01:00.000Z',
    finishedAt: '2026-11-15T10:05:00.000Z',
    durationMs: 240_000,
    ...overrides,
});

const report = (overrides: Partial<ReadinessReport> = {}): ReadinessReport => ({
    id: 'report-1',
    repository: 'acme/api',
    ref: null,
    pullRequest: 7,
    verdict: 'pass',
    checks: [
        { id: 'evaluations', label: 'Evaluations', status: 'pass', detail: 'smoke 12/12', evidence: null },
        { id: 'checks', label: 'Checks', status: 'pass', detail: 'all green', evidence: null },
    ],
    createdAt: '2026-11-15T10:10:00.000Z',
    ...overrides,
});

const preview = (overrides: Partial<Preview> = {}): Preview => ({
    id: 'preview-1',
    repository: 'acme/web',
    pullRequest: 9,
    ref: null,
    jobId: null,
    url: 'https://preview.example/9',
    environmentId: null,
    health: 'healthy',
    healthDetail: '200 in 80ms',
    checkedAt: '2026-11-15T10:20:00.000Z',
    createdAt: '2026-11-15T10:15:00.000Z',
    ...overrides,
});

const changeset = (overrides: Partial<Changeset> = {}): Changeset => ({
    id: 'changeset-1',
    title: 'Rename the field',
    jobId: null,
    state: 'proposed',
    repositories: [
        { repository: 'acme/api', dependsOn: [], order: 1, status: 'pending', pullRequestUrl: null, error: null },
        { repository: 'acme/web', dependsOn: ['acme/api'], order: 2, status: 'pending', pullRequestUrl: null, error: null },
    ],
    createdAt: '2026-11-15T10:30:00.000Z',
    ...overrides,
});

describe('buildBoard', () => {
    it('is empty, not zero-filled, when nothing has run', () => {
        const cards = buildBoard({ trains: [] });
        expect(cards).toEqual([]);
        expect(countByColumn(cards)).toEqual({ gate: 0, failing: 0, ready: 0, released: 0 });
        expect(BOARD_META.released.empty).toBe('No releases yet.');
    });

    it('puts recorded readiness in ready and failing with the blocking check', () => {
        const cards = buildBoard({
            trains: [],
            readiness: [
                report({ id: 'pass' }),
                report({ id: 'block', verdict: 'block', checks: [{ id: 'incidents', label: 'Incidents', status: 'block', detail: 'checkout 500s', evidence: null }] }),
            ],
        });
        const by = cardsByColumn(cards);
        expect(by.ready.map((card) => card.id)).toEqual(['readiness:pass']);
        expect(by.failing).toHaveLength(1);
        expect(by.failing[0]!.reason).toBe('Incidents: checkout 500s');
        expect(by.failing[0]!.source).toBe('measured');
        expect(by.ready[0]!.source).toBe('measured');
    });

    it('turns a missing gate into unreported evidence and a failed job into measured failure', () => {
        const missing = buildBoard({ trains: [], jobs: [job({ id: 'solo' })] });
        // A succeeded job with no PR has build evidence only; its train is waiting on the other gates.
        expect(missing[0]!.column).toBe('gate');
        expect(missing[0]!.source).toBe('unreported');
        expect(missing[0]!.reason).toContain('No recorded');

        const failed = buildBoard({
            trains: [],
            jobs: [job({ id: 'failed', state: 'FAILED', failureKind: 'agent_failure', failureMessage: 'exit code 1', repositoryFullName: 'acme/other' })],
        });
        expect(failed[0]!.column).toBe('failing');
        expect(failed[0]!.reason).toBe('Build gate failed: exit code 1');
        expect(failed[0]!.action.params).toEqual({ jobId: 'failed' });
    });

    it('sorts a train by publish evidence, not by wishful thinking', () => {
        const train = (jobs: ReleaseJob[]) => buildBoard({ trains: [], jobs })[0]!;
        // Publish evidence exists (a pull request was published), so it is a recorded release.
        expect(train([job({ pullRequestUrl: 'https://github.com/acme/api/pull/7' })]).column).toBe('released');
        // Only build evidence: ready to release, publish is the next step.
        const solo = train([job()]);
        expect(solo.column).toBe('gate');
    });

    it('maps preview health: unreachable is failing, unknown is waiting on a gate, healthy is absent', () => {
        const cards = buildBoard({
            trains: [],
            previews: [
                preview({ id: 'down', health: 'unreachable', healthDetail: 'connection refused' }),
                preview({ id: 'unknown', health: 'unknown', healthDetail: '' }),
                preview({ id: 'ok' }),
            ],
        });
        expect(cards.map((card) => [card.id, card.column])).toEqual([
            ['preview:down', 'failing'],
            ['preview:unknown', 'gate'],
        ]);
        expect(cards[0]!.reason).toBe('Preview unreachable: connection refused');
    });

    it('records changeset publication and exposes a failed repository', () => {
        const cards = buildBoard({
            trains: [],
            changesets: [
                changeset({
                    id: 'done',
                    state: 'published',
                    repositories: [{ repository: 'acme/api', dependsOn: [], order: 1, status: 'published', pullRequestUrl: 'https://github.com/acme/api/pull/3', error: null }],
                }),
                changeset({
                    id: 'broken',
                    state: 'partial',
                    repositories: [{ repository: 'acme/api', dependsOn: [], order: 1, status: 'failed', pullRequestUrl: null, error: 'protected branch' }],
                }),
            ],
        });
        const by = cardsByColumn(cards);
        expect(by.released[0]!.reason).toBe('All 1 pull request recorded as published');
        expect(by.released[0]!.action.href).toBe('https://github.com/acme/api/pull/3');
        expect(by.failing[0]!.reason).toBe('acme/api: protected branch');
    });

    it('never reports an unknown duration as a number', () => {
        expect(jobDuration(null)).toBe('not measured');
        expect(jobDuration(undefined)).toBe('not measured');
        expect(jobDuration(90_000)).toBe('1m 30s');
    });

    it('counts each card once across the four columns', () => {
        const cards = buildBoard({
            trains: [],
            jobs: [job({ id: 'a' }), job({ id: 'b', repositoryFullName: 'acme/web' })],
            readiness: [report()],
            previews: [preview({ health: 'unknown' })],
            changesets: [changeset()],
        });
        const counts = countByColumn(cards);
        expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(cards.length);
    });
});

describe('trainColumn', () => {
    it('needs every non-publish gate before a train is ready, and treats publish as the release step', () => {
        const build = job({ id: 'build' });
        const review = job({ id: 'review', role: 'code_reviewer', branchName: 'release/1.4.0', baseRef: null, issueTitle: 'Review the change' });
        const test = job({ id: 'test', role: 'qa_tester', branchName: 'release/1.4.0', baseRef: null, issueTitle: 'Test the change' });
        const security = job({ id: 'security', role: 'investigator', branchName: 'release/1.4.0', baseRef: null, issueTitle: 'Security audit' });
        const [readyTrain] = buildBoard({ trains: [], jobs: [build, review, test, security] });
        expect(readyTrain!.column).toBe('ready');
        expect(readyTrain!.source).toBe('estimated');
        expect(readyTrain!.reason).toContain('publish is the next step');
    });
});
