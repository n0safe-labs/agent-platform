import { NotFoundException } from '@nestjs/common';
import {
    applyHarnessRolloutDecision,
    buildHarnessScorecards,
    HARNESS_ROLLOUT_KIND,
    defaultHarnessRolloutPlan,
    diffHarnessSpecs,
    evaluateHarnessRollout,
    explainHarnessSpec,
    harnessAbBucket,
    harnessRolloutAdmission,
    harnessRolloutEnforcement,
    harnessSaveGate,
    harnessScorecardsCsv,
    harnessSpecSchema,
    insertHarnessSnippet,
    phaseToSnippet,
    rolloutPercentage,
    simulateHarnessCosts,
    type HarnessRunRecord,
    type HarnessSpec,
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
        return [...this.rows.values()].flat().filter((row) => (!kind || row.kind === kind) && (!scope || row.scope === scope));
    }

    async put(kind: string, scope: string, key: string, data: Record<string, unknown>): Promise<DocumentView> {
        return this.seed(scope, key, data, kind);
    }
}

const service = (fake: FakeDocuments) => new HarnessExecutorService(fake as unknown as DocumentsService);

const spec = (overrides: Record<string, unknown> = {}): HarnessSpec =>
    harnessSpecSchema.parse({
        id: 'build',
        name: 'Build',
        version: '1.0.0',
        variables: [{ name: 'task', type: 'string', required: true }],
        phases: [
            {
                id: 'implement',
                name: 'Implement',
                role: 'implementer',
                prompt: 'Do {{task}} with {{unknown}}.',
                tools: { allow: ['read', 'write_file'] },
            },
        ],
        completion: { requirePhases: ['implement'], criteria: ['tests pass'] },
        maxSteps: 10,
        ...overrides,
    });

describe('cost and latency simulator', () => {
    it('prices each model and picks the cheapest and fastest', () => {
        const simulation = simulateHarnessCosts({
            spec: spec(),
            models: [
                { model: 'expensive', inputUsdPerMillion: 30, outputUsdPerMillion: 120, tokensPerSecond: 20 },
                { model: 'cheap', inputUsdPerMillion: 1, outputUsdPerMillion: 2, tokensPerSecond: 100 },
            ],
        });
        expect(simulation.models).toHaveLength(2);
        expect(simulation.models[1]!.totals.costUsd).toBeLessThan(simulation.models[0]!.totals.costUsd);
        expect(simulation.models[1]!.totals.minutes).toBeLessThan(simulation.models[0]!.totals.minutes);
        expect(simulation.models[1]!.cheapest).toBe(true);
        expect(simulation.models[1]!.fastest).toBe(true);
        expect(simulation.models[0]!.delta.costPct).toBe(0);
        expect(simulation.models[1]!.delta.costPct).toBeLessThan(0);
        expect(simulation.models[0]!.timeSource).toBe('throughput');
        // 6 default steps x 400 output tokens / 100 tokens per second = 24 seconds.
        expect(simulation.models[1]!.totals.minutes).toBeCloseTo(0.4, 2);
    });

    it('uses the historical median duration for time and reports the cost delta', () => {
        const simulation = simulateHarnessCosts({
            spec: spec(),
            models: [{ model: 'default', inputUsdPerMillion: 3, outputUsdPerMillion: 15 }],
            history: { jobs: 4, medianDurationMs: 600_000, medianCostUsd: 2 },
        });
        expect(simulation.models[0]!.timeSource).toBe('history');
        expect(simulation.models[0]!.totals.minutes).toBe(10);
        expect(simulation.historyDelta?.timePct).toBe(0);
        expect(simulation.historyDelta?.costPct).not.toBe(0);
        expect(simulation.models[0]!.phases.reduce((sum, phase) => sum + phase.minutes, 0)).toBeCloseTo(10, 1);
    });
});

describe('staged rollout', () => {
    it('defaults to 5%, 25%, 100% and reports the current share', () => {
        const plan = defaultHarnessRolloutPlan({ project: 'p', harnessKey: 'build' });
        expect(plan.stages).toEqual([5, 25, 100]);
        expect(plan.state).toBe('active');
        expect(rolloutPercentage(plan)).toBe(5);
        expect(plan.history.at(-1)?.action).toBe('created');
    });

    it('holds until the sample floor, advances on success and stops at 100%', () => {
        const plan = defaultHarnessRolloutPlan({ project: 'p', harnessKey: 'build', policy: { minSamples: 2 } });
        const hold = evaluateHarnessRollout(plan, [{ status: 'succeeded', refused: false }]);
        expect(hold.action).toBe('hold');
        expect(hold.nextPercentage).toBe(25);

        const advanced = applyHarnessRolloutDecision(plan, evaluateHarnessRollout(plan, [
            { status: 'succeeded', refused: false },
            { status: 'succeeded', refused: false },
        ]), '2026-01-02T00:00:00.000Z');
        expect(rolloutPercentage(advanced)).toBe(25);

        const last = { ...advanced, stageIndex: 2 };
        const complete = evaluateHarnessRollout(last, [
            { status: 'succeeded', refused: false },
            { status: 'succeeded', refused: false },
        ]);
        expect(complete.action).toBe('advance');
        expect(complete.complete).toBe(true);
        expect(applyHarnessRolloutDecision(last, complete, '2026-01-03T00:00:00.000Z').state).toBe('complete');
    });

    it('falls back immediately on a refusal and on a failure rate above the ceiling', () => {
        const plan = defaultHarnessRolloutPlan({ project: 'p', harnessKey: 'build', policy: { minSamples: 2, maxFailureRate: 0.25 } });
        const refusal = evaluateHarnessRollout(plan, [{ status: 'succeeded', refused: true }]);
        expect(refusal.action).toBe('fallback');
        const failed = evaluateHarnessRollout(plan, [
            { status: 'failed', refused: false },
            { status: 'succeeded', refused: false },
        ]);
        expect(failed.action).toBe('fallback');
        const applied = applyHarnessRolloutDecision(plan, failed, '2026-01-02T00:00:00.000Z');
        expect(applied.state).toBe('rolled_back');
        expect(rolloutPercentage(applied)).toBe(0);
    });
});

describe('reusable phase snippets', () => {
    it('captures the prompt variables and inserts the phase with a unique id', () => {
        const source = spec();
        const snippet = phaseToSnippet(source.phases[0]!, source, { scope: 'p', key: 'build', phaseId: 'implement', version: 1 });
        expect(snippet.variables.map((variable) => variable.name)).toEqual(['task', 'unknown']);

        const result = insertHarnessSnippet(source, snippet);
        expect(result.phaseId).toBe('implement-2');
        expect(result.spec.phases).toHaveLength(2);
        expect(result.addedVariables).toEqual(['unknown']);
        expect(result.spec.variables.map((variable) => variable.name)).toContain('unknown');
    });

    it('warns when a variable clashes instead of silently changing its type', () => {
        const source = spec({ variables: [{ name: 'task', type: 'number' }] });
        const snippet = phaseToSnippet(source.phases[0]!, source);
        const target = spec({ variables: [{ name: 'task', type: 'string' }] });
        const result = insertHarnessSnippet(target, snippet);
        expect(result.warnings.some((warning) => warning.includes('stays string'))).toBe(true);
        expect(result.spec.variables.find((variable) => variable.name === 'task')?.type).toBe('string');
    });
});

describe('explain this spec', () => {
    it('names the phases, the budget, the checks and the risky grants', () => {
        const explanation = explainHarnessSpec(spec());
        expect(explanation.headline).toContain('Build');
        expect(explanation.phases[0]).toContain('Implement');
        expect(explanation.budgets.some((line) => line.includes('Harness step cap: 10'))).toBe(true);
        expect(explanation.checks.some((line) => line.includes('tests pass'))).toBe(true);
        expect(explanation.risks.some((risk) => risk.kind === 'open_approval' && risk.phaseId === 'implement')).toBe(true);
        expect(explanation.risks.some((risk) => risk.kind === 'broad_capability')).toBe(true);
    });

    it('reports an empty harness instead of inventing content', () => {
        const explanation = explainHarnessSpec(spec({ phases: [], completion: {}, maxSteps: 0 }));
        expect(explanation.headline).toContain('no phases');
        expect(explanation.risks).toHaveLength(0);
    });
});

describe('cross-project scorecards', () => {
    const rows = [
        {
            project: 'alpha',
            harnessKey: 'build',
            jobs: 10,
            succeeded: 9,
            failed: 1,
            cancelled: 0,
            successRate: 0.9,
            medianDurationMs: 60_000,
            medianCostUsd: 0.5,
            totalCostUsd: 5,
            meanEvalScore: 90,
            lastUsedAt: '2026-01-01T00:00:00.000Z',
            phaseMedians: [],
        },
        {
            project: 'beta',
            harnessKey: 'build',
            jobs: 10,
            succeeded: 4,
            failed: 6,
            cancelled: 0,
            successRate: 0.4,
            medianDurationMs: 300_000,
            medianCostUsd: 3,
            totalCostUsd: 30,
            meanEvalScore: 40,
            lastUsedAt: '2026-01-01T00:00:00.000Z',
            phaseMedians: [],
        },
    ];

    it('ranks the cheaper, faster, healthier harness first and exports CSV', () => {
        const scorecards = buildHarnessScorecards(
            { rows },
            [
                { project: 'alpha', harnessKey: 'build', score: 90, grade: 'healthy', errors: 0, warnings: 1 },
                { project: 'beta', harnessKey: 'build', score: 50, grade: 'at_risk', errors: 2, warnings: 0 },
            ],
        );
        expect(scorecards.rows[0]!.project).toBe('alpha');
        expect(scorecards.rows[0]!.rank).toBe(1);
        expect(scorecards.best?.project).toBe('alpha');
        expect(scorecards.cheapest?.project).toBe('alpha');
        expect(scorecards.fastest?.project).toBe('alpha');
        expect(scorecards.totals.projects).toBe(2);
        expect(scorecards.totals.successRate).toBeCloseTo(0.65);

        const csv = harnessScorecardsCsv(scorecards);
        expect(csv.split('\n')[0]).toContain('composite');
        expect(csv.split('\n')[1]).toContain('alpha');
        expect(csv.split('\n')[2]).toContain('beta');
    });

    it('marks missing health as neutral instead of dropping the row', () => {
        const scorecards = buildHarnessScorecards({ rows }, []);
        expect(scorecards.rows).toHaveLength(2);
        expect(scorecards.rows.every((row) => row.healthScore === null)).toBe(true);
        expect(scorecards.notes.length).toBeGreaterThan(0);
    });
});

describe('studio service surface', () => {
    it('previews and saves a prompt edit as a new document version', async () => {
        const fake = new FakeDocuments();
        fake.seed('p', 'build', spec());
        const harnesses = service(fake);

        const preview = await harnesses.editPrompt({ document: { scope: 'p', key: 'build' }, phaseId: 'implement', prompt: 'Do {{task}}.' });
        expect(preview.saved).toBe(false);
        expect(preview.document.version).toBe(1);
        expect(preview.issues.filter((issue) => issue.code === 'unknown_variable')).toHaveLength(0);
        expect(preview.preview.missing).toEqual(['task']);
        expect(preview.suggestions.some((suggestion) => suggestion.name === 'task')).toBe(true);

        const saved = await harnesses.editPrompt({ document: { scope: 'p', key: 'build' }, phaseId: 'implement', prompt: 'Do {{task}}.', save: true, variables: { task: 'the thing' } });
        expect(saved.saved).toBe(true);
        expect(saved.document.version).toBe(2);
        expect(saved.preview.text).toBe('Do the thing.');
    });

    it('persists a rollout plan and applies the fallback decision', async () => {
        const fake = new FakeDocuments();
        fake.seed('p', 'build', spec());
        const harnesses = service(fake);

        const created = await harnesses.saveRollout({ scope: 'p', key: 'build' });
        expect(created.plan.stages).toEqual([5, 25, 100]);
        expect((await harnesses.rollout({ scope: 'p', key: 'build' })).plan?.state).toBe('active');

        const evaluated = await harnesses.evaluateRolloutPlan({
            scope: 'p',
            key: 'build',
            outcomes: [{ status: 'succeeded', refused: true }],
        });
        expect(evaluated.decision.action).toBe('fallback');
        expect(evaluated.plan.state).toBe('rolled_back');
    });

    it('saves a snippet, inserts it and explains the stored harness', async () => {
        const fake = new FakeDocuments();
        fake.seed('p', 'build', spec());
        const harnesses = service(fake);

        const saved = await harnesses.saveSnippet({ scope: 'p', key: 'implement-v1', document: { scope: 'p', key: 'build' }, phaseId: 'implement' });
        expect(saved.entry.snippet.variables.map((variable) => variable.name)).toEqual(['task', 'unknown']);

        const inserted = await harnesses.insertSnippet({
            document: { scope: 'p', key: 'build' },
            snippet: { scope: 'p', key: 'implement-v1' },
            save: true,
        });
        expect(inserted.phaseId).toBe('implement-2');
        expect(inserted.saved).toBe(true);
        expect(inserted.document.version).toBe(2);

        const explained = await harnesses.explain({ document: { scope: 'p', key: 'build' } });
        expect(explained.explanation.phases).toHaveLength(2);
    });

    it('aggregates scorecards across projects from stored usage', async () => {
        const fake = new FakeDocuments();
        fake.seed('alpha', 'build', spec(), 'harness');
        fake.seed('beta', 'build', spec(), 'harness');
        const harnesses = service(fake);
        const record = (project: string, status: HarnessRunRecord['status']): HarnessRunRecord => ({
            project,
            harnessKey: 'build',
            harnessVersion: 1,
            jobId: `${project}-${Math.random()}`,
            status,
            durationMs: 1000,
            costUsd: 0.1,
            evalScore: 80,
            variant: null,
            experiment: null,
            phases: [],
            at: '2026-01-01T00:00:00.000Z',
        });
        await harnesses.recordUsage(record('alpha', 'succeeded'));
        await harnesses.recordUsage(record('beta', 'failed'));

        const scorecards = await harnesses.scorecards();
        expect(scorecards.rows).toHaveLength(2);
        expect(scorecards.rows[0]!.project).toBe('alpha');
        expect((await harnesses.scorecardsCsv()).csv).toContain('"alpha"');
    });
});

const cleanSpec = (name: string): HarnessSpec =>
    harnessSpecSchema.parse({
        id: 'build',
        name,
        version: '1.0.0',
        phases: [{ id: 'work', name: 'Work', role: 'implementer', prompt: 'Do it.' }],
        completion: { requirePhases: ['work'], criteria: ['done'] },
        maxSteps: 10,
    });

describe('save gating and the save diff', () => {
    it('blocks on errors only: warnings and notes never close the gate', () => {
        expect(harnessSaveGate([{ severity: 'error', message: 'empty prompt' }])).toMatchObject({ allowed: false, errors: ['empty prompt'] });
        expect(harnessSaveGate([{ severity: 'warning', message: 'long prompt' }])).toMatchObject({ allowed: true, errors: [], warnings: ['long prompt'] });
        expect(harnessSaveGate([])).toMatchObject({ allowed: true, errors: [], warnings: [] });
    });

    it('shows the before/after prompt and the changed field deterministically', () => {
        const before = cleanSpec('Before');
        const after = harnessSpecSchema.parse({ ...before, phases: [{ ...before.phases[0]!, prompt: 'Do it twice.' }] });
        const diff = diffHarnessSpecs(before, after);
        expect(diff.identical).toBe(false);
        expect(diff.prompts).toEqual([{ phaseId: 'work', before: 'Do it.', after: 'Do it twice.' }]);
        expect(diffHarnessSpecs(after, after).identical).toBe(true);
    });
});

describe('cost provenance', () => {
    it('reuses a recorded per-phase median for the baseline and labels the rest estimated', () => {
        const simulation = simulateHarnessCosts({
            spec: harnessSpecSchema.parse({
                ...cleanSpec('Cost'),
                phases: [
                    { id: 'work', name: 'Work', role: 'implementer', prompt: 'Do it.' },
                    { id: 'verify', name: 'Verify', role: 'verifier', prompt: 'Check it.' },
                ],
                completion: { requirePhases: ['work'], criteria: ['done'] },
            }),
            models: [
                { model: 'baseline', inputUsdPerMillion: 3, outputUsdPerMillion: 15 },
                { model: 'cheap', inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
            ],
            history: {
                jobs: 2,
                phases: [{ phaseId: 'work', jobs: 2, medianCostUsd: 1.5, medianDurationMs: 60_000 }],
            },
        });
        const [baseline, cheap] = simulation.models;
        expect(baseline!.phases[0]).toMatchObject({ phaseId: 'work', costUsd: 1.5, costSource: 'measured', timeSource: 'history' });
        expect(baseline!.phases[1]).toMatchObject({ phaseId: 'verify', costSource: 'estimated' });
        expect(baseline!.costSource).toBe('mixed');
        expect(cheap!.phases.every((phase) => phase.costSource === 'estimated')).toBe(true);
        expect(cheap!.costSource).toBe('estimated');
        expect(simulation.notes.some((note) => /prices you supplied|Prices are yours/i.test(note))).toBe(true);
    });
});

describe('rollout enforcement', () => {
    const planFor = (targetVersion: number | null, percentageStage = 100) =>
        defaultHarnessRolloutPlan({ project: 'p', harnessKey: 'build', targetVersion, stages: [percentageStage] });

    const jobIdWithBucket = (test: (bucket: number) => boolean): string => {
        for (let index = 0; index < 10_000; index += 1) {
            const jobId = `job-${index}`;
            if (test(harnessAbBucket(jobId))) return jobId;
        }
        throw new Error('no job id matched the bucket predicate');
    };

    it('routes inside the stage to the target and outside it to the previous version', () => {
        const plan = planFor(3, 50);
        const inside = harnessRolloutAdmission(plan, jobIdWithBucket((bucket) => bucket < 50), 3);
        expect(inside).toMatchObject({ admitted: true, version: 3, targetVersion: 3, previousVersion: 2 });
        const outside = harnessRolloutAdmission(plan, jobIdWithBucket((bucket) => bucket >= 50), 3);
        expect(outside).toMatchObject({ admitted: false, version: 2, targetVersion: 3, previousVersion: 2 });
        expect(harnessRolloutEnforcement(plan, 3)).toMatchObject({ enforced: true, mechanism: 'executor-version-routing', targetVersion: 3, previousVersion: 2 });
    });

    it('refuses instead of pretending when there is no previous version', () => {
        const plan = planFor(1, 50);
        const outside = harnessRolloutAdmission(plan, jobIdWithBucket((bucket) => bucket >= 50), 1);
        expect(outside).toMatchObject({ admitted: false, version: null, previousVersion: null });
        expect(outside.reason).toMatch(/refused/);
        expect(harnessRolloutEnforcement(null, 1)).toMatchObject({ enforced: false, mechanism: 'none' });
    });

    it('builds the profile from the routed version and refuses an unrouteable job', async () => {
        const fake = new FakeDocuments();
        fake.seed('p', 'build', cleanSpec('v1'));
        fake.seed('p', 'build', cleanSpec('v2'));
        fake.seed('p', 'build', cleanSpec('v3'));
        const harnesses = service(fake);
        await harnesses.saveRollout({ scope: 'p', key: 'build', targetVersion: 3, stages: [100] });

        const admitted = await harnesses.buildProfile({ document: { scope: 'p', key: 'build' }, jobId: 'job-1' });
        expect(admitted.document.version).toBe(3);
        expect(admitted.rollout).toMatchObject({ admitted: true, version: 3 });

        const plan = defaultHarnessRolloutPlan({ project: 'p', harnessKey: 'build', targetVersion: 3, stages: [100] });
        fake.seed('p', 'build', { ...plan, state: 'paused' }, HARNESS_ROLLOUT_KIND);
        const previous = await harnesses.buildProfile({ document: { scope: 'p', key: 'build' }, jobId: 'job-2' });
        expect(previous.document.version).toBe(2);
        expect(previous.rollout).toMatchObject({ admitted: false, version: 2 });

        const firstPlan = defaultHarnessRolloutPlan({ project: 'p', harnessKey: 'build', targetVersion: 1, stages: [100] });
        fake.seed('p', 'build', { ...firstPlan, state: 'paused' }, HARNESS_ROLLOUT_KIND);
        const refused = await harnesses.buildProfile({ document: { scope: 'p', key: 'build' }, jobId: 'job-3' });
        expect(refused.ok).toBe(false);
        expect(refused.refusal?.reasons.some((reason) => /no previous version/.test(reason))).toBe(true);
    });
});
