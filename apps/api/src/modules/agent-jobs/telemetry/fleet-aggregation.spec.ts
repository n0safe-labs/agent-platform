import { describe, expect, it } from 'vitest';
import { buildFailureTaxonomy } from './failure-taxonomy';
import { buildHarnessReport, buildMetricsRows, METRICS_CSV_HEADER, metricsCsv, type HarnessJobSample } from './harness-report';
import { buildToolMatrix } from './tool-matrix';

const job = (patch: Partial<HarnessJobSample> & Pick<HarnessJobSample, 'id'>): HarnessJobSample => ({
    repository: 'acme/web',
    role: 'issue_solver',
    state: 'SUCCEEDED',
    createdAt: '2026-01-01T10:00:00.000Z',
    startedAt: '2026-01-01T10:00:00.000Z',
    finishedAt: '2026-01-01T10:00:01.000Z',
    ...patch,
});

describe('buildHarnessReport', () => {
    const samples: HarnessJobSample[] = [
        job({ id: 'a', harnessDocument: 'studio', harnessVersion: 1, state: 'SUCCEEDED', finishedAt: '2026-01-01T10:00:01.000Z', costUsd: 0.2 }),
        job({ id: 'b', harnessDocument: 'studio', harnessVersion: 1, state: 'FAILED', finishedAt: '2026-01-01T10:00:03.000Z', costUsd: 0.4 }),
        job({ id: 'c', harnessDocument: 'studio', harnessVersion: 1, state: 'CANCELLED', finishedAt: '2026-01-01T10:00:00.500Z' }),
        job({ id: 'd', repository: 'acme/api', state: 'SUCCEEDED', finishedAt: '2026-01-01T10:00:02.000Z' }),
    ];

    it('groups by harness document/version and computes success, median, p95 and mean cost', () => {
        const report = buildHarnessReport(samples);
        expect(report.groups.map((group) => group.key)).toEqual(['studio@1', 'platform default']);
        expect(report.groups[0]).toMatchObject({
            document: 'studio',
            version: 1,
            jobs: 3,
            finished: 3,
            succeeded: 1,
            failed: 1,
            cancelled: 1,
            successRate: 0.5,
            medianDurationMs: 1000,
            p95DurationMs: 3000,
            meanCostUsd: 0.3,
            costedJobs: 2,
        });
        expect(report.groups[1]).toMatchObject({ jobs: 1, successRate: 1, medianDurationMs: 2000, meanCostUsd: null });
        expect(report.totals).toMatchObject({
            jobs: 4,
            succeeded: 2,
            failed: 1,
            cancelled: 1,
            successRate: 2 / 3,
            medianDurationMs: 1500,
            p95DurationMs: 3000,
            meanCostUsd: 0.3,
            costedJobs: 2,
        });
    });

    it('keeps a variant separate and reports an empty window when nothing ran', () => {
        const report = buildHarnessReport([job({ id: 'x', harnessDocument: 'studio', harnessVersion: 2, harnessVariant: 'b' })]);
        expect(report.groups[0].key).toBe('studio@2#b');
        expect(buildHarnessReport([])).toMatchObject({ groups: [], totals: { jobs: 0, successRate: 0, medianDurationMs: null }, window: { from: null, to: null } });
    });
});

describe('metrics rows and CSV', () => {
    const samples: HarnessJobSample[] = [
        job({ id: 'a', state: 'SUCCEEDED', finishedAt: '2026-01-01T10:00:01.000Z', costUsd: 0.2 }),
        job({ id: 'b', state: 'FAILED', finishedAt: '2026-01-01T10:00:03.000Z', costUsd: 0.4 }),
        job({ id: 'c', state: 'CANCELLED', finishedAt: '2026-01-01T10:00:00.500Z' }),
        job({ id: 'd', repository: 'acme/api', createdAt: '2026-01-02T09:00:00.000Z', startedAt: '2026-01-02T09:00:00.000Z', finishedAt: '2026-01-02T09:00:02.000Z' }),
    ];

    it('buckets per UTC day and repository', () => {
        expect(buildMetricsRows(samples)).toEqual([
            {
                period: '2026-01-01',
                repository: 'acme/web',
                jobs: 3,
                success: 1,
                failed: 1,
                cancelled: 1,
                successRate: 0.5,
                p50DurationMs: 1000,
                p95DurationMs: 3000,
                meanCostUsd: 0.3,
            },
            {
                period: '2026-01-02',
                repository: 'acme/api',
                jobs: 1,
                success: 1,
                failed: 0,
                cancelled: 0,
                successRate: 1,
                p50DurationMs: 2000,
                p95DurationMs: 2000,
                meanCostUsd: null,
            },
        ]);
    });

    it('emits a quoted, newline-terminated CSV with the agreed header', () => {
        const csv = metricsCsv([{ ...buildMetricsRows(samples)[0]!, repository: 'acme/web,"edge"' }]);
        const lines = csv.trimEnd().split('\n');
        expect(lines[0]).toBe(METRICS_CSV_HEADER.join(','));
        expect(lines[1]).toContain('"acme/web,""edge"""');
        expect(csv.endsWith('\n')).toBe(true);
        expect(metricsCsv([])).toBe(`${METRICS_CSV_HEADER.join(',')}\n`);
    });
});

describe('buildFailureTaxonomy', () => {
    const failures = [
        { jobId: '1', repository: 'acme/web', role: 'issue_solver', failureKind: 'build_failed', failureMessage: 'Tests failed: 2\nstack', createdAt: '2026-01-01T10:00:00.000Z' },
        { jobId: '2', repository: 'acme/web', role: 'issue_solver', failureKind: 'build_failed', failureMessage: 'Tests failed: 2\nstack', createdAt: '2026-01-01T11:00:00.000Z', harnessDocument: 'studio', harnessVersion: 3 },
        { jobId: '3', repository: 'acme/api', role: 'code_reviewer', failureKind: null, failureMessage: '  timed out   waiting ' , createdAt: '2026-01-01T12:00:00.000Z' },
    ];

    it('groups by kind with top repositories, reasons and newest examples', () => {
        const taxonomy = buildFailureTaxonomy(failures, { recentPerGroup: 1, recent: 2 });
        expect(taxonomy.total).toBe(3);
        expect(taxonomy.groups.map((group) => group.kind)).toEqual(['build_failed', 'unclassified']);
        expect(taxonomy.groups[0]).toMatchObject({
            count: 2,
            share: 2 / 3,
            repositories: [{ repository: 'acme/web', count: 2 }],
            reasons: [{ reason: 'Tests failed: 2 stack', count: 2 }],
        });
        expect(taxonomy.groups[0].recent).toHaveLength(1);
        expect(taxonomy.groups[0].recent[0]).toMatchObject({ jobId: '2', harness: 'studio@3' });
        expect(taxonomy.groups[1].reasons[0]).toEqual({ reason: 'timed out waiting', count: 1 });
        expect(taxonomy.recent.map((example) => example.jobId)).toEqual(['3', '2']);
    });

    it('handles an empty window', () => {
        expect(buildFailureTaxonomy([])).toMatchObject({ total: 0, groups: [], recent: [], window: { from: null, to: null } });
    });
});

describe('buildToolMatrix', () => {
    it('builds tool × role counts and per-job rows, newest totals first', () => {
        const matrix = buildToolMatrix([
            { jobId: 'j1', role: 'issue_solver', tool: 'bash' },
            { jobId: 'j1', role: 'issue_solver', tool: 'bash', ok: false },
            { jobId: 'j2', role: 'code_reviewer', tool: 'read' },
            { jobId: 'j2', role: 'code_reviewer', tool: 'bash' },
        ]);
        expect(matrix.roles).toEqual(['code_reviewer', 'issue_solver']);
        expect(matrix.tools[0]).toEqual({ tool: 'bash', total: 3, errors: 1, byRole: { code_reviewer: 1, issue_solver: 2 } });
        expect(matrix.tools[1]).toEqual({ tool: 'read', total: 1, errors: 0, byRole: { code_reviewer: 1 } });
        expect(matrix.jobs).toEqual([
            { jobId: 'j1', role: 'issue_solver', total: 2, errors: 1, byTool: { bash: 2 } },
            { jobId: 'j2', role: 'code_reviewer', total: 2, errors: 0, byTool: { bash: 1, read: 1 } },
        ]);
        expect(matrix.totalCalls).toBe(4);
        expect(matrix.totalErrors).toBe(1);
    });

    it('rejects an empty tool or job id', () => {
        expect(() => buildToolMatrix([{ jobId: 'j', role: 'r', tool: ' ' }])).toThrow(TypeError);
        expect(() => buildToolMatrix([{ jobId: '', role: 'r', tool: 'bash' }])).toThrow(TypeError);
        expect(buildToolMatrix([])).toEqual({ roles: [], tools: [], jobs: [], totalCalls: 0, totalErrors: 0 });
    });
});
