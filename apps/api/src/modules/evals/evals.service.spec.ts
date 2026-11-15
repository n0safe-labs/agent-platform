import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { DocumentsService } from '@/modules/documents/documents.service';
import type { CreateAgentJobInput } from '@/modules/agent-jobs/services/agent-jobs.service';
import { EvalsService } from './evals.service';

class FakeRepository {
    rows: Array<Record<string, any>> = [];
    private sequence = 0;

    private id() {
        return `00000000-0000-0000-0000-${String(++this.sequence).padStart(12, '0')}`;
    }

    async list(kind?: string, scope?: string) {
        const current = new Map<string, Record<string, any>>();
        for (const row of this.rows) current.set(`${row.kind}\0${row.scope}\0${row.key}`, row);
        return [...current.values()].filter((row) => (!kind || row.kind === kind) && (!scope || row.scope === scope));
    }

    async find(kind: string, scope: string, key: string, version?: number) {
        return this.rows.filter((row) => row.kind === kind && row.scope === scope && row.key === key && (!version || row.version === version)).at(-1) ?? null;
    }

    async versions(kind: string, scope: string, key: string) {
        return this.rows.filter((row) => row.kind === kind && row.scope === scope && row.key === key).reverse();
    }

    async insert(values: Record<string, any>) {
        const row = { id: this.id(), createdAt: new Date(), updatedAt: new Date(), ...values };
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

function build() {
    const repository = new FakeRepository();
    const documents = new DocumentsService(repository as never);
    const jobs = { createJob: vi.fn(async (_input: CreateAgentJobInput) => ({ job: { id: 'job-eval-1' }, created: true })) };
    const service = new EvalsService(documents, jobs as never);
    return { service, documents, jobs, repository };
}

type Harness = ReturnType<typeof build>['service'];

const RICH_OUTPUT = { output: { value: 42, text: 'hello world', meta: { ok: true }, score: 0.9 }, cost: 0.2, durationMs: 100 };

async function seed(service: Harness) {
    await service.putCase('global', 'strict', {
        prompt: 'Answer true.',
        checks: [{ type: 'equals', path: 'ok', expected: true }],
    });
    await service.putCase('global', 'rich', {
        prompt: 'Give the whole shape.',
        weight: 3,
        checks: [
            { type: 'equals', path: 'value', expected: 42 },
            { type: 'contains', path: 'text', value: 'hello' },
            { type: 'regex', path: 'text', pattern: 'wor\\w+', flags: 'i' },
            { type: 'exists', path: 'meta.ok' },
            { type: 'number', path: 'score', min: 0.8, max: 1 },
        ],
    });
    await service.putSuite('global', 'suite', { cases: ['strict', 'rich'], baselineRunKey: null });
}

const target = { repositoryFullName: 'acme/shop', sourcePlugin: 'github' };

describe('suite and case CRUD', () => {
    it('versions documents and removes every version', async () => {
        const { service } = build();
        const first = await service.putSuite('global', 'suite', { cases: ['a'] });
        const second = await service.putSuite('global', 'suite', { cases: ['a', 'b'] });
        expect(first.version).toBe(1);
        expect(second.version).toBe(2);
        expect((await service.getSuite('global', 'suite')).cases).toEqual(['a', 'b']);
        expect((await service.listSuites('global')).map((suite) => suite.key)).toEqual(['suite']);
        expect(await service.removeSuite('global', 'suite')).toBe(2);
        expect(await service.listSuites('global')).toEqual([]);
    });

    it('rejects malformed definitions before writing', async () => {
        const { service } = build();
        await expect(service.putSuite('global', 'empty', { cases: [] })).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.putSuite('global', 'dupe', { cases: ['a', 'a'] })).rejects.toThrow('listed twice');
        await expect(service.putCase('global', 'bad', { checks: [] })).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            service.putCase('global', 'bad', { checks: [{ type: 'unknown' } as never] }),
        ).rejects.toThrow('unknown type');
        await expect(
            service.putExperiment('global', 'bad', { variants: [{ name: 'a', harness: 'h' }, { name: 'a', harness: 'h' }] }),
        ).rejects.toThrow('listed twice');
        await expect(
            service.putExperiment('global', 'bad', { variants: [{ name: 'a', harness: 'h' }], guardrails: { maxScoreDrop: 0.1 } }),
        ).rejects.toThrow('baselineVariant');
    });
});

describe('duplicating cases', () => {
    it('copies the definition to a new key without touching the source', async () => {
        const { service } = build();
        await seed(service);

        const copy = await service.duplicateCase('global', 'rich', 'rich-copy');
        expect(copy.key).toBe('rich-copy');
        expect(copy.version).toBe(1);
        expect(copy.checks).toEqual((await service.getCase('global', 'rich')).checks);
        expect(copy.weight).toBe(3);
        expect((await service.getCase('global', 'rich')).key).toBe('rich');
        expect((await service.listCases('global')).map((entry) => entry.key).sort()).toEqual(['rich', 'rich-copy', 'strict']);
    });

    it('refuses an existing key and an unknown source', async () => {
        const { service } = build();
        await seed(service);

        await expect(service.duplicateCase('global', 'rich', 'strict')).rejects.toThrow('already exists');
        await expect(service.duplicateCase('global', 'rich', 'rich')).rejects.toThrow('already exists');
        await expect(service.duplicateCase('global', 'missing', 'copy')).rejects.toThrow('No eval-case document');
        expect((await service.getCase('global', 'strict')).checks).toHaveLength(1);
    });
});

describe('suite validation', () => {
    it('reports broken references, duplicates and warnings without writing', async () => {
        const { service, documents } = build();
        await service.putCase('global', 'good', { prompt: 'Answer.', checks: [{ type: 'exists', path: 'ok' }] });
        await service.putCase('global', 'bare', { checks: [{ type: 'exists', path: 'ok', weight: 0 }], weight: 0 });
        // Duplicates can only come from documents written before suiteProblem enforced uniqueness.
        await documents.put('eval-suite', 'global', 'suite', { cases: ['good', 'ghost', 'good', 'bare'] });

        const validation = await service.validateSuite('global', 'suite');
        expect(validation).toMatchObject({ suiteKey: 'suite', ok: false, missingCases: ['ghost'], duplicateCases: ['good'] });
        expect(validation.invalidChecks).toEqual([]);
        expect(validation.warnings.map((entry) => entry.caseKey)).toEqual(['bare', 'bare', 'bare']);
        expect(validation.warnings.map((entry) => entry.warning)).toEqual([
            'no prompt; a case job falls back to a generic prompt',
            'weight 0 never contributes to the suite score',
            'a check has weight 0 and cannot affect the case score',
        ]);
        expect((await documents.list('eval-run', 'global'))).toEqual([]);
    });

    it('flags malformed checks and stays valid when only warnings remain', async () => {
        const { service, documents } = build();
        await service.putCase('global', 'good', { prompt: 'Answer.', checks: [{ type: 'exists', path: 'ok' }] });
        await service.putSuite('global', 'suite', { cases: ['good'] });
        expect(await service.validateSuite('global', 'suite')).toMatchObject({ ok: true, missingCases: [], duplicateCases: [], invalidChecks: [], warnings: [] });

        // Older documents can predate caseProblem; write one through the repository-backed store.
        await documents.put('eval-case', 'global', 'legacy', { checks: [{ type: 'mystery' }] });
        await service.putSuite('global', 'suite', { cases: ['good', 'legacy'] });
        const validation = await service.validateSuite('global', 'suite');
        expect(validation.ok).toBe(false);
        expect(validation.invalidChecks).toEqual([{ caseKey: 'legacy', problem: 'check 0 has an unknown type' }]);
    });

    it('fails on a suite that does not exist', async () => {
        const { service } = build();
        await expect(service.validateSuite('global', 'nope')).rejects.toThrow('No eval-suite document');
    });
});

describe('scoring and golden baselines', () => {
    it('scores every check kind and weights cases in the suite score', async () => {
        const { service } = build();
        await seed(service);

        const all = await service.scoreSuite('global', 'suite', {
            strict: { output: { ok: true } },
            rich: RICH_OUTPUT,
        });
        expect(all).toMatchObject({ passed: 2, failed: 0, total: 2, passRate: 1, score: 1 });
        expect(all.cases.find((result) => result.caseId === 'rich')?.checks.every((check) => check.passed)).toBe(true);

        const weighted = await service.scoreSuite('global', 'suite', {
            strict: { output: { ok: false } },
            rich: RICH_OUTPUT,
        });
        expect(weighted.score).toBe(0.75);
        expect(weighted.passRate).toBe(0.5);
    });

    it('persists runs and reports a regression against the golden baseline', async () => {
        const { service, documents } = build();
        await seed(service);

        const baseline = await service.recordRun({
            key: 'baseline',
            suiteKey: 'suite',
            outputs: { strict: { output: { ok: true } }, rich: RICH_OUTPUT },
        });
        expect(baseline.summary.score).toBe(1);

        const current = await service.recordRun({
            key: 'current',
            suiteKey: 'suite',
            baselineRunKey: 'baseline',
            outputs: { strict: { output: { ok: false } }, rich: RICH_OUTPUT },
        });
        expect(current.summary.score).toBe(0.75);
        expect(current.regression).toMatchObject({ regressed: true, newlyFailed: ['strict'], reasons: ['new-failures', 'score-drop'] });

        const compared = await service.compareToBaseline('global', 'current', 'baseline');
        expect(compared.scoreDelta).toBe(-0.25);
        expect((await documents.list('eval-run', 'global')).map((row) => row.key).sort()).toEqual(['baseline', 'current']);
    });

    it('records a single-case run without failing the suite’s other cases', async () => {
        const { service } = build();
        await seed(service);
        const run = await service.recordRun({
            key: 'one-case',
            suiteKey: 'suite',
            caseKey: 'strict',
            outputs: { strict: { output: { ok: true } } },
        });
        expect(run.caseKey).toBe('strict');
        expect(run.summary).toMatchObject({ total: 1, passed: 1, failed: 0, score: 1 });
    });

    it('fails a case whose output is missing instead of inventing one', async () => {
        const { service } = build();
        await seed(service);
        const run = await service.recordRun({
            key: 'partial',
            suiteKey: 'suite',
            outputs: { strict: { output: { ok: true } } },
        });
        expect(run.summary.cases.find((result) => result.caseId === 'rich')).toMatchObject({ missing: true, passed: false, score: 0 });
    });

    it('refuses a suite that references a missing case', async () => {
        const { service } = build();
        await service.putSuite('global', 'orphan', { cases: ['nope'] });
        await expect(service.scoreSuite('global', 'orphan', {})).rejects.toThrow('missing case');
    });
});

describe('A/B experiments', () => {
    it('assigns the same job id to the same weighted variant', async () => {
        const { service } = build();
        await service.putExperiment('global', 'ab', {
            variants: [
                { name: 'alpha', harness: 'harness-a', weight: 1 },
                { name: 'beta', harness: 'harness-b', model: 'model-b', weight: 3 },
            ],
        });

        const first = await service.assign('global', 'ab', 'job-42');
        const again = await service.assign('global', 'ab', 'job-42');
        expect(again.variant.name).toBe(first.variant.name);

        const seen = new Set<string>();
        for (let index = 0; index < 80; index += 1) seen.add((await service.assign('global', 'ab', `job-${index}`)).variant.name);
        expect(seen).toEqual(new Set(['alpha', 'beta']));
    });

    it('aggregates metrics, applies guardrails and picks a winner', async () => {
        const { service } = build();
        await seed(service);
        await service.putExperiment('global', 'ab', {
            suiteKey: 'suite',
            baselineVariant: 'alpha',
            variants: [
                { name: 'alpha', harness: 'harness-a' },
                { name: 'beta', harness: 'harness-b' },
            ],
            guardrails: { minScore: 0.6, maxAvgCost: 1, maxScoreDrop: 0.1 },
        });

        await service.recordRun({
            key: 'alpha-run',
            suiteKey: 'suite',
            experimentKey: 'ab',
            variant: 'alpha',
            outputs: { strict: { output: { ok: true }, cost: 0.2 }, rich: { ...RICH_OUTPUT, cost: 0.2 } },
        });
        await service.recordRun({
            key: 'beta-run',
            suiteKey: 'suite',
            experimentKey: 'ab',
            variant: 'beta',
            outputs: { strict: { output: { ok: false }, cost: 2 }, rich: { ...RICH_OUTPUT, cost: 2 } },
        });

        const report = await service.aggregateExperiment('global', 'ab');
        const alpha = report.variants.find((variant) => variant.variant === 'alpha')!;
        const beta = report.variants.find((variant) => variant.variant === 'beta')!;
        expect(alpha).toMatchObject({ runs: 1, cases: 2, passed: 2, failed: 0, passRate: 1, score: 1, avgCost: 0.4 });
        expect(alpha.guardrails.passed).toBe(true);
        expect(beta).toMatchObject({ runs: 1, cases: 2, passed: 1, failed: 1, passRate: 0.5, score: 0.75, avgCost: 4 });
        expect(beta.guardrails.passed).toBe(false);
        expect(beta.guardrails.violations.some((violation) => violation.includes('average cost'))).toBe(true);
        expect(beta.guardrails.violations.some((violation) => violation.includes('below baseline'))).toBe(true);
        expect(report).toMatchObject({ winner: 'alpha' });
    });

    it('does not let a run claim an unknown variant', async () => {
        const { service } = build();
        await seed(service);
        await service.putExperiment('global', 'ab', { suiteKey: 'suite', variants: [{ name: 'alpha', harness: 'a' }] });
        await expect(
            service.recordRun({ suiteKey: 'suite', experimentKey: 'ab', variant: 'ghost', outputs: {} }),
        ).rejects.toThrow('no variant "ghost"');
    });
});

describe('running cases as jobs', () => {
    it('creates a real job with the harness and model and returns the expected checks', async () => {
        const { service, jobs } = build();
        await seed(service);

        const handle = await service.runCase({
            suiteKey: 'suite',
            caseKey: 'strict',
            harness: 'claude-code',
            model: 'opus',
            target,
        });

        expect(handle).toMatchObject({
            jobId: 'job-eval-1',
            created: true,
            suiteKey: 'suite',
            caseKey: 'strict',
            harness: 'claude-code',
            model: 'opus',
            prompt: 'Answer true.',
        });
        expect(handle.checks).toEqual([{ type: 'equals', path: 'ok', expected: true }]);
        expect(jobs.createJob).toHaveBeenCalledWith(
            expect.objectContaining({
                repositoryFullName: 'acme/shop',
                sourcePlugin: 'github',
                codePlugin: 'github',
                agentProvider: 'claude-code',
                agentModel: 'opus',
                targetType: 'task',
                target: { type: 'task' },
            }),
        );
        expect(await service.listRuns('global')).toEqual([]);
    });

    it('assigns a variant and uses its harness and model', async () => {
        const { service, jobs } = build();
        await seed(service);
        await service.putExperiment('global', 'ab', {
            suiteKey: 'suite',
            variants: [
                { name: 'alpha', harness: 'harness-a' },
                { name: 'beta', harness: 'harness-b' },
            ],
        });

        const assignment = await service.assign('global', 'ab', 'job-77');
        const handle = await service.runExperimentCase({ experimentKey: 'ab', caseKey: 'strict', jobId: 'job-77', target });

        expect(handle.variant).toBe(assignment.variant.name);
        expect(jobs.createJob).toHaveBeenCalledWith(
            expect.objectContaining({
                agentProvider: assignment.variant.harness,
                agentModel: assignment.variant.model ?? null,
                issueTitle: 'Eval suite/strict',
            }),
        );
    });

    it('refuses a case that is not in the suite', async () => {
        const { service, jobs } = build();
        await seed(service);
        await expect(
            service.runCase({ suiteKey: 'suite', caseKey: 'other', harness: 'h', target }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(jobs.createJob).not.toHaveBeenCalled();
    });
});

describe('comparing and running whole suites', () => {
    it('compares any two stored runs, not only the configured baseline', async () => {
        const { service } = build();
        await seed(service);
        await service.recordRun({ key: 'baseline', suiteKey: 'suite', outputs: { strict: { output: { ok: true } }, rich: RICH_OUTPUT } });
        await service.recordRun({ key: 'current', suiteKey: 'suite', outputs: { strict: { output: { ok: false } }, rich: RICH_OUTPUT } });

        const report = await service.compareRuns({ key: 'current' }, { key: 'baseline' });
        expect(report.scoreDelta).toBe(-0.25);
        expect(report.newlyFailed).toEqual(['strict']);
    });

    it('starts one job per case and skips a case whose definition is missing', async () => {
        const { service, jobs } = build();
        await seed(service);
        await service.putSuite('global', 'suite', { cases: ['strict', 'rich', 'ghost'] });

        const result = await service.runSuite({ suiteKey: 'suite', harness: 'native-agent', target });
        expect(result.jobs.map((job) => job.caseKey)).toEqual(['strict', 'rich']);
        expect(result.skipped).toEqual([{ caseKey: 'ghost', reason: 'the case definition is missing' }]);
        const keys = jobs.createJob.mock.calls.map(([input]) => input.idempotencyKey ?? '');
        expect(keys).toHaveLength(2);
        expect(keys.every((key) => key.includes(':strict:') || key.includes(':rich:'))).toBe(true);
        expect(new Set(keys).size).toBe(2);
    });

    it('returns the existing job instead of duplicating a case', async () => {
        const { service, jobs } = build();
        await seed(service);
        const seen = new Set<string>();
        jobs.createJob.mockImplementation(async (input: CreateAgentJobInput) => {
            const key = input.idempotencyKey ?? '';
            const created = !seen.has(key);
            seen.add(key);
            return { job: { id: 'job-eval-1' }, created };
        });

        expect((await service.runSuite({ suiteKey: 'suite', harness: 'h', target })).jobs.every((job) => job.created)).toBe(true);
        const again = await service.runSuite({ suiteKey: 'suite', harness: 'h', target });
        expect(again.jobs.every((job) => job.created)).toBe(false);
        expect(jobs.createJob).toHaveBeenCalledTimes(4);
    });
});
