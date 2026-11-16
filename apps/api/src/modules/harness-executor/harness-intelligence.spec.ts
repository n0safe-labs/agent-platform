import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
    HARNESS_TEMPLATE_IDS,
    appendConformancePoint,
    applyHarnessLintFixes,
    buildHarnessConformanceTrend,
    buildHarnessDag,
    estimateHarnessCost,
    harnessSpecSchema,
    inferHarnessVariables,
    lintHarness,
    parseConformancePoints,
    suggestHarnessLintFixes,
    type HarnessConformanceRunPoint,
} from '@agent-platform/api-contracts';
import { describe, expect, it } from 'vitest';
import type { DocumentsService, DocumentView } from '@/modules/documents/documents.service';
import { HarnessExecutorService } from './harness-executor.service';

class Docs {
    private readonly rows = new Map<string, DocumentView[]>();
    failWrites = false;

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
        if (!row) throw new NotFoundException(`missing ${kind}/${scope}/${key}`);
        return row;
    }

    async list(): Promise<DocumentView[]> {
        return [...this.rows.values()].flat();
    }

    async put(kind: string, scope: string, key: string, data: Record<string, unknown>): Promise<DocumentView> {
        if (this.failWrites) throw new Error('the store is down');
        return this.seed(scope, key, data, kind);
    }
}

const service = (docs: Docs) => new HarnessExecutorService(docs as unknown as DocumentsService);

const baseSpec = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
    harnessSpecSchema.parse({
        id: 'build',
        name: 'Build',
        version: '1.0.0',
        variables: [{ name: 'task', type: 'string', required: true }],
        phases: [{ id: 'implement', name: 'Implement', role: 'implementer', prompt: 'Do {{task}}', tools: { allow: ['write_file'] } }],
        completion: { requirePhases: ['implement'], criteria: ['done'] },
        ...overrides,
    }) as unknown as Record<string, unknown>;

describe('phase DAG', () => {
    const spec = harnessSpecSchema.parse(
        baseSpec({
            phases: [
                { id: 'entry', name: 'Entry', prompt: 'start' },
                { id: 'work', name: 'Work', prompt: 'work', requires: ['entry'], tools: { allow: ['read_file'] } },
                { id: 'review', name: 'Review', prompt: 'review', requires: ['work'] },
                { id: 'left', name: 'Left', prompt: 'left', requires: ['right'] },
                { id: 'right', name: 'Right', prompt: 'right', requires: ['left'] },
                { id: 'orphan', name: 'Orphan', prompt: 'orphan', requires: ['ghost'] },
            ],
            completion: { requirePhases: ['entry', 'work', 'review'] },
        }),
    );

    it('layers entry phases first and reports cycles, unreachable phases and dangling requires', () => {
        const dag = buildHarnessDag(spec);
        const byId = new Map(dag.nodes.map((node) => [node.id, node]));
        expect(byId.get('entry')!.level).toBe(0);
        expect(byId.get('work')!.level).toBe(1);
        expect(byId.get('review')!.level).toBe(2);
        expect(dag.levels[0]).toEqual(['entry', 'orphan']);
        expect(dag.cycles).toEqual([['left', 'right']]);
        expect(dag.cyclic).toEqual(['left', 'right']);
        expect(dag.unreachable.sort()).toEqual(['left', 'orphan', 'right']);
        expect(dag.missingRequires).toEqual([{ phaseId: 'orphan', requires: ['ghost'] }]);
        expect(byId.get('left')!.cyclic).toBe(true);
        expect(byId.get('orphan')!.unreachable).toBe(true);
        expect(dag.edges).toEqual(
            expect.arrayContaining([
                { from: 'entry', to: 'work' },
                { from: 'work', to: 'review' },
                { from: 'left', to: 'right' },
            ]),
        );
        // A dangling `requires` never becomes an edge.
        expect(dag.edges.some((edge) => edge.to === 'orphan')).toBe(false);
    });

    it('keeps tools and budgets on the node so the Studio can label it', () => {
        const dag = buildHarnessDag(spec);
        const work = dag.nodes.find((node) => node.id === 'work')!;
        expect(work.tools).toEqual(['read_file']);
        expect(work.budgets.maxSteps).toBe(0);
    });
});

describe('lint auto-fix', () => {
    it('adds a completion contract that requires every phase', () => {
        const spec = harnessSpecSchema.parse({ id: 'a', name: 'A', version: '1.0.0', phases: [{ id: 'one', name: 'One', prompt: 'go' }] });
        const fixes = suggestHarnessLintFixes(spec);
        const fix = fixes.find((entry) => entry.payload.kind === 'add_completion')!;
        expect(fix.patches[0]).toMatchObject({ path: 'completion' });
        const applied = applyHarnessLintFixes(spec, [fix]);
        expect(applied.applied).toEqual([fix.id]);
        expect(applied.spec.completion.requirePhases).toEqual(['one']);
        expect(lintHarness(applied.spec).ok).toBe(true);
    });

    it('removes unknown tools from the harness and phase allowlists', () => {
        const spec = harnessSpecSchema.parse(
            baseSpec({
                tools: { allow: ['read_file', 'teleport'], deny: ['ghost_tool'] },
                phases: [{ id: 'implement', name: 'Implement', prompt: 'Do {{task}}', tools: { allow: ['teleport', 'write_file'] } }],
            }),
        );
        const fixes = suggestHarnessLintFixes(spec, { knownTools: ['read_file', 'write_file'] });
        const removed = fixes.filter((fix) => fix.payload.kind === 'remove_unknown_tool');
        expect(removed).toHaveLength(3);
        const applied = applyHarnessLintFixes(spec, removed);
        expect(applied.spec.tools.allow).toEqual(['read_file']);
        expect(applied.spec.tools.deny).toEqual([]);
        expect(applied.spec.phases[0]!.tools.allow).toEqual(['write_file']);
        expect(applied.skipped).toEqual([]);
    });

    it('clamps a phase budget to the harness cap and raises an impossible cap', () => {
        const spec = harnessSpecSchema.parse(
            baseSpec({
                maxSteps: 5,
                phases: [{ id: 'implement', name: 'Implement', prompt: 'Do {{task}}', budgets: { maxSteps: 20 } }],
            }),
        );
        const fixes = suggestHarnessLintFixes(spec);
        const clamp = fixes.find((fix) => fix.payload.kind === 'clamp_phase_budget')!;
        const clamped = applyHarnessLintFixes(spec, [clamp]);
        expect(clamped.spec.phases[0]!.budgets.maxSteps).toBe(5);

        const wide = harnessSpecSchema.parse(
            baseSpec({
                maxSteps: 5,
                phases: [
                    { id: 'one', name: 'One', prompt: 'Do {{task}}', budgets: { maxSteps: 4 } },
                    { id: 'two', name: 'Two', prompt: 'Do {{task}}', budgets: { maxSteps: 4 } },
                ],
            }),
        );
        const raise = suggestHarnessLintFixes(wide).find((fix) => fix.payload.kind === 'raise_harness_budget')!;
        expect(applyHarnessLintFixes(wide, [raise]).spec.maxSteps).toBe(8);
    });

    it('drops dangling requires and completion references, and reports what needs a person', () => {
        const spec = harnessSpecSchema.parse(
            baseSpec({
                phases: [{ id: 'implement', name: 'Implement', prompt: 'Do {{task}}', requires: ['ghost'] }],
                completion: { requirePhases: ['implement', 'phantom'], criteria: ['done'] },
            }),
        );
        const fixes = suggestHarnessLintFixes(spec);
        const references = fixes.filter((fix) => fix.payload.kind === 'remove_unknown_phase_reference');
        expect(references).toHaveLength(2);
        const applied = applyHarnessLintFixes(spec, references);
        expect(applied.spec.phases[0]!.requires).toEqual([]);
        expect(applied.spec.completion.requirePhases).toEqual(['implement']);
        expect(buildHarnessDag(applied.spec).unreachable).toEqual([]);

        const empty = harnessSpecSchema.parse({ id: 'e', name: 'E', version: '1.0.0', phases: [] });
        const emptyFixes = suggestHarnessLintFixes(empty);
        expect(emptyFixes.map((fix) => fix.payload.kind)).toEqual(['add_completion']);
        const manual = lintHarness(empty).issues.filter(
            (issue) => !emptyFixes.some((fix) => fix.code === issue.code && (fix.phaseId ?? null) === (issue.phaseId ?? null)),
        );
        expect(manual.map((issue) => issue.code)).toEqual(['no_phases']);
    });

    it('is idempotent: applying the same fixes twice skips the second pass', () => {
        const spec = harnessSpecSchema.parse(baseSpec({ tools: { allow: ['teleport'] } }));
        const fixes = suggestHarnessLintFixes(spec, { knownTools: ['write_file'] });
        const once = applyHarnessLintFixes(spec, fixes);
        const twice = applyHarnessLintFixes(once.spec, fixes);
        expect(twice.applied).toEqual([]);
        expect(twice.skipped).toHaveLength(fixes.length);
    });
});

describe('harness templates', () => {
    it('ships five lint-clean harnesses with phases, prompts and tools', () => {
        for (const id of HARNESS_TEMPLATE_IDS) {
            const spec = harnessSpecSchema.parse(
                (service(new Docs()).templates().find((template) => template.id === id)?.spec ?? null),
            );
            expect(spec.id).toBe(id);
            expect(spec.phases.length).toBeGreaterThanOrEqual(3);
            expect(spec.phases.every((phase) => phase.prompt.trim().length > 0)).toBe(true);
            expect(spec.tools.allow.length).toBeGreaterThan(0);
            expect(spec.phases.every((phase) => (phase.tools.allow ?? []).length > 0)).toBe(true);
            expect(lintHarness(spec).ok).toBe(true);
            expect(buildHarnessDag(spec).cycles).toEqual([]);
            expect(buildHarnessDag(spec).unreachable).toEqual([]);
        }
    });

    it('lists the gallery in a stable order with parsed specs', () => {
        const templates = service(new Docs()).templates();
        expect(templates.map((template) => template.id)).toEqual([...HARNESS_TEMPLATE_IDS]);
        expect(templates.map((template) => template.name)).toEqual([
            'Security review',
            'Migration',
            'Refactor',
            'Documentation pass',
            'Test campaign',
        ]);
        expect(templates.map((template) => template.phaseCount)).toEqual([3, 4, 4, 3, 3]);
    });
});

describe('variable inference', () => {
    it('infers types, defaults and enum options from a JSON sample', () => {
        const result = inferHarnessVariables({
            sample: {
                task: 'fix the login redirect',
                maxRetries: 3,
                dryRun: true,
                mode: 'fast',
                tags: ['api', 'ui'],
                options: { level: 'high' },
                nothing: null,
            },
        });
        const byName = new Map(result.variables.map((variable) => [variable.name, variable]));
        expect(byName.get('task')).toMatchObject({ type: 'string', default: 'fix the login redirect', required: false });
        expect(byName.get('maxRetries')).toMatchObject({ type: 'number', default: 3 });
        expect(byName.get('dryRun')).toMatchObject({ type: 'boolean', default: true });
        expect(byName.get('tags')).toMatchObject({ type: 'enum', options: ['api', 'ui'] });
        expect(byName.get('options_level')).toMatchObject({ type: 'string', default: 'high' });
        expect(byName.get('nothing')).toMatchObject({ type: 'string', required: true, default: null });
        expect(result.warnings).toEqual([]);
    });

    it('turns prompt placeholders into required strings and keeps sample names sanitized', () => {
        const result = inferHarnessVariables({ prompt: 'Review {{repo}} against {{branch}}', sample: { 'repo.name': 'agent-platform' } });
        expect(result.variables.map((variable) => variable.name)).toEqual(['repo_name', 'repo', 'branch']);
        expect(result.variables.find((variable) => variable.name === 'branch')).toMatchObject({ type: 'string', required: true });
    });

    it('warns instead of guessing when the input has no usable shape', () => {
        expect(inferHarnessVariables({ sample: [1, 2, 3] }).warnings).toContain('the sample must be a JSON object; it was ignored');
        expect(inferHarnessVariables({ prompt: 'no placeholders here' }).warnings).toContain('the prompt has no {{placeholder}} to infer from');
        expect(inferHarnessVariables({ sample: {} }).warnings).toEqual(['the sample has no keys to infer from']);
    });

    it('rejects a sample that is not JSON at the endpoint boundary', () => {
        expect(() => service(new Docs()).inferVariables({ sample: '{nope' })).toThrow(BadRequestException);
    });
});

describe('pre-run cost estimate', () => {
    const spec = harnessSpecSchema.parse(
        baseSpec({
            tools: { allow: ['write_file', 'read_file'] },
            phases: [
                { id: 'implement', name: 'Implement', prompt: 'Do {{task}} carefully.', tools: { allow: ['write_file', 'read_file'] } },
                { id: 'review', name: 'Review', prompt: 'Review the result.', tools: { allow: ['read_file'] }, budgets: { maxSteps: 2 } },
            ],
            completion: { requirePhases: ['implement', 'review'], criteria: ['done'] },
        }),
    );

    it('sizes each phase from its prompt, tools and budget', () => {
        const estimate = estimateHarnessCost(spec, { variables: { task: 'x' } });
        expect(estimate.phases).toHaveLength(2);
        const [implement, review] = estimate.phases;
        expect(implement!.promptChars).toBe('Do x carefully.'.length);
        expect(implement!.promptTokens).toBe(Math.ceil(implement!.promptChars / 4));
        expect(implement!.toolTokens).toBe(2 * 120);
        expect(implement!.steps).toBe(6);
        expect(implement!.stepsFromBudget).toBe(false);
        expect(implement!.inputTokens).toBe(implement!.contextTokensPerStep * 6);
        expect(implement!.outputTokens).toBe(6 * 400);
        expect(review!.steps).toBe(2);
        expect(review!.stepsFromBudget).toBe(true);
        expect(estimate.totals.steps).toBe(8);
        expect(estimate.totals.totalTokens).toBe(estimate.phases.reduce((sum, phase) => sum + phase.totalTokens, 0));
        expect(estimate.assumptions.inputUsdPerMillion).toBe(3);
        expect(estimate.assumptionLines).toHaveLength(5);
        expect(estimate.overBudget).toBe(false);
    });

    it('flags a phase that would cross its token or cost budget and a harness step cap', () => {
        const tight = harnessSpecSchema.parse(
            baseSpec({
                maxSteps: 3,
                phases: [
                    { id: 'implement', name: 'Implement', prompt: 'Do {{task}}', budgets: { maxTokens: 10, maxCostUsd: 0.0001 } },
                ],
            }),
        );
        const estimate = estimateHarnessCost(tight, { variables: { task: 'x' } });
        expect(estimate.overBudget).toBe(true);
        expect(estimate.phases[0]!.overBudget.join(' ')).toContain('token budget');
        expect(estimate.phases[0]!.overBudget.join(' ')).toContain('budget');
        expect(estimate.warnings.some((warning) => warning.includes('above the harness cap'))).toBe(true);
    });

    it('honours assumption overrides', () => {
        const cheap = estimateHarnessCost(spec, { variables: { task: 'x' }, assumptions: { inputUsdPerMillion: 0, outputUsdPerMillion: 0 } });
        expect(cheap.totals.costUsd).toBe(0);
        expect(cheap.assumptionLines[4]).toBe('pricing $0/million input and $0/million output tokens');
    });
});

describe('conformance trend', () => {
    const point = (at: string, score: number, regressions = 0): HarnessConformanceRunPoint => ({
        at,
        documentVersion: 1,
        score,
        total: 4,
        passed: Math.round((score / 100) * 4),
        failed: 4 - Math.round((score / 100) * 4),
        regressions,
    });

    it('builds the delta and the regression flag from the last two runs', () => {
        const trend = buildHarnessConformanceTrend('build', [
            point('2026-01-02T00:00:00.000Z', 50, 2),
            point('2026-01-01T00:00:00.000Z', 100, 0),
            point('2026-01-03T00:00:00.000Z', 75, 1),
        ]);
        expect(trend.points.map((entry) => entry.score)).toEqual([100, 50, 75]);
        expect(trend.latest!.score).toBe(75);
        expect(trend.previous!.score).toBe(50);
        expect(trend.delta).toBe(25);
        expect(trend.regressed).toBe(false);
        expect(buildHarnessConformanceTrend('build', [point('2026-01-01T00:00:00.000Z', 100)]).regressed).toBe(false);
        expect(buildHarnessConformanceTrend('build', [point('2026-01-01T00:00:00.000Z', 100), point('2026-01-02T00:00:00.000Z', 100, 1)]).regressed).toBe(true);
    });

    it('caps the stored points and ignores malformed rows', () => {
        const points = Array.from({ length: 60 }, (_, index) => point(`2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`, index));
        expect(appendConformancePoint(points.slice(0, 50), point('2026-02-01T00:00:00.000Z', 99))).toHaveLength(50);
        expect(parseConformancePoints([{ at: 'x' }, point('2026-01-01T00:00:00.000Z', 100)])).toHaveLength(1);
        expect(parseConformancePoints('nope')).toEqual([]);
    });

    it('records every conformance run and reads the trend back per harness version', async () => {
        const docs = new Docs();
        docs.seed('global', 'build', baseSpec());
        const harness = service(docs);

        const first = await harness.runConformance({
            document: { scope: 'global', key: 'build' },
            samples: [{ name: 'ok', variables: { task: 'x' }, expected: { compileOk: true, lintOk: true } }],
        });
        expect(first.recorded).toMatchObject({ score: 100, documentVersion: 1, regressions: 0 });

        docs.seed('global', 'build', baseSpec()); // A second harness version exists; the trend still keys on the harness key.
        const second = await harness.runConformance({
            document: { scope: 'global', key: 'build' },
            samples: [{ name: 'now fails', expected: { compileOk: true } }],
        });
        expect(second.recorded).toMatchObject({ score: 0, documentVersion: 2, regressions: 0 });

        const trend = await harness.conformanceTrend({ scope: 'global', key: 'build' });
        expect(trend.trend.runs).toBe(2);
        expect(trend.trend.points.map((entry) => entry.documentVersion)).toEqual([1, 2]);
        expect(trend.trend.delta).toBe(-100);
        expect(trend.trend.regressed).toBe(true);
        expect(trend.document.version).toBe(2);
    });

    it('returns an empty trend before any run and never fails the run when the store rejects the write', async () => {
        const docs = new Docs();
        docs.seed('global', 'build', baseSpec());
        const harness = service(docs);
        expect((await harness.conformanceTrend({ scope: 'global', key: 'build' })).trend).toMatchObject({
            runs: 0,
            latest: null,
            regressed: false,
        });

        docs.failWrites = true;
        const report = await harness.runConformance({
            document: { scope: 'global', key: 'build' },
            samples: [{ name: 'ok', variables: { task: 'x' }, expected: { compileOk: true } }],
        });
        expect(report.score).toBe(100);
        expect(report.recorded).toBeNull();
    });
});

describe('new harness endpoints through the service', () => {
    it('returns the DAG, the fixes, a preview apply and a saved apply', async () => {
        const docs = new Docs();
        docs.seed('global', 'build', baseSpec({ tools: { allow: ['write_file', 'teleport'] } }));
        const harness = service(docs);

        expect((await harness.dag({ scope: 'global', key: 'build' })).dag.nodes.map((node) => node.id)).toEqual(['implement']);

        const fixes = await harness.lintFixes({ document: { scope: 'global', key: 'build' }, knownTools: ['write_file'] });
        expect(fixes.fixes.map((fix) => fix.payload.kind)).toContain('remove_unknown_tool');
        expect(fixes.report.ok).toBe(false);

        const preview = await harness.applyLintFixes({
            document: { scope: 'global', key: 'build' },
            knownTools: ['write_file'],
        });
        expect(preview.saved).toBe(false);
        expect(preview.spec.tools.allow).toEqual(['write_file']);
        expect(preview.remaining.ok).toBe(true);
        expect(preview.document.version).toBe(1);

        const saved = await harness.applyLintFixes({
            document: { scope: 'global', key: 'build' },
            knownTools: ['write_file'],
            save: true,
        });
        expect(saved.saved).toBe(true);
        expect(saved.document.version).toBe(2);
        expect((await docs.get('harness', 'global', 'build')).version).toBe(2);
        expect((await docs.get('harness', 'global', 'build')).data.tools).toMatchObject({ allow: ['write_file'] });
    });

    it('estimates tokens and cost for a stored harness', async () => {
        const docs = new Docs();
        docs.seed('global', 'build', baseSpec());
        const report = await service(docs).estimate({ document: { scope: 'global', key: 'build' }, variables: { task: 'x' } });
        expect(report.estimate.phases[0]!.phaseId).toBe('implement');
        expect(report.estimate.totals.totalTokens).toBeGreaterThan(0);
        expect(report.document.version).toBe(1);
    });
});
