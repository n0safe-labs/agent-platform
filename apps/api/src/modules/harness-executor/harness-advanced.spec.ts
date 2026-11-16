import { NotFoundException } from '@nestjs/common';
import {
    HARNESS_POLICY_PRESETS,
    applyHarnessPolicyPreset,
    composeHarnessPatches,
    evaluateHarnessCondition,
    explicitHarnessPatch,
    harnessSpecSchema,
    lintHarness,
    phaseCapabilityConflicts,
    planHarnessMigration,
    resolvePhaseCapabilities,
    scoreHarnessHealth,
    simulateHarness,
    validateHarnessCondition,
    type HarnessSpec,
} from '@agent-platform/api-contracts';
import { describe, expect, it } from 'vitest';
import type { DocumentsService, DocumentView } from '@/modules/documents/documents.service';
import { harnessPolicyEnv } from './harness-executor.env';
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
        phases: [{ id: 'implement', name: 'Implement', role: 'implementer', prompt: 'Do the task.' }],
        completion: { requirePhases: ['implement'] },
        ...overrides,
    });

describe('harness composition', () => {
    const base = spec({ name: 'Base', tools: { allow: ['read'], deny: [], approval: [] } });

    it('merges a base patch chain and names the fields the local document overrode', () => {
        const local = explicitHarnessPatch({ name: 'Derived', phases: [{ id: 'implement', prompt: 'Do it carefully.' }] });
        const composed = composeHarnessPatches([explicitHarnessPatch(base), local]);
        expect(composed.spec.phases[0]!.prompt).toBe('Do it carefully.');
        expect(composed.spec.tools.allow).toEqual(['read']);
        expect(composed.spec.description).toBe('');
        expect(composed.overriddenFields).toContain('name');
        expect(composed.overriddenFields).toContain('phases.implement.prompt');
        expect(composed.inheritedFields).toContain('tools.allow.read');
    });

    it('keeps the base value when the local document never declares it, even when a base has defaults', () => {
        const grandparent = explicitHarnessPatch({ maxSteps: 50, completion: { requirePhases: ['implement'] } });
        const parent = explicitHarnessPatch({ name: 'Parent' });
        const composed = composeHarnessPatches([grandparent, parent, explicitHarnessPatch({ name: 'Leaf' })]);
        expect(composed.spec.maxSteps).toBe(50);
        expect(composed.spec.completion.requirePhases).toEqual(['implement']);
    });

    it('reads the chain through documents, flags a cycle and still returns the local spec', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'base', spec({ name: 'Base' }));
        fake.seed('global', 'derived', { ...spec({ name: 'Derived' }), extends: { scope: 'global', key: 'base' } });
        const report = await service(fake).composition({ scope: 'global', key: 'derived' });
        expect(report.ok).toBe(true);
        expect(report.chain.map((entry) => entry.key)).toEqual(['base', 'derived']);
        expect(report.base?.key).toBe('base');
        expect(report.spec.name).toBe('Derived');

        fake.seed('global', 'a', { ...spec({ name: 'A' }), extends: { scope: 'global', key: 'b' } });
        fake.seed('global', 'b', { ...spec({ name: 'B' }), extends: { scope: 'global', key: 'a' } });
        const cyclic = await service(fake).composition({ scope: 'global', key: 'a' });
        expect(cyclic.ok).toBe(false);
        expect(cyclic.issues.map((issue) => issue.code)).toContain('composition_cycle');
        expect(cyclic.lint.issues.map((issue) => issue.code)).toContain('composition_cycle');
    });

    it('reports a missing base as a lint error', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'orphan', { ...spec(), extends: { scope: 'global', key: 'ghost' } });
        const report = await service(fake).composition({ scope: 'global', key: 'orphan' });
        expect(report.ok).toBe(false);
        expect(report.base).toBeNull();
        expect(report.issues[0]).toMatchObject({ code: 'composition_missing_base', key: 'ghost' });
    });
});

describe('harness policy presets', () => {
    it('ships three bundles in a stable order', () => {
        expect(HARNESS_POLICY_PRESETS.map((preset) => preset.id)).toEqual(['safe', 'balanced', 'autonomous']);
    });

    it('applies the safe bundle to tools, approvals, budgets and every phase, and lints clean', () => {
        const before = spec({ tools: { allow: ['write'], deny: [], approval: [] } });
        const result = applyHarnessPolicyPreset(before, 'safe');
        expect(result.spec.tools.allow).not.toContain('write');
        expect(result.spec.tools.deny).toContain('write');
        expect(result.spec.tools.approval[0]).toMatchObject({ tool: '*', mode: 'before' });
        expect(result.spec.maxSteps).toBe(40);
        expect(result.spec.phases[0]!.approval).toBe('before');
        expect(result.spec.phases[0]!.budgets.maxCostUsd).toBe(2);
        expect(result.changes.some((line) => line.includes('tools.allow'))).toBe(true);
        expect(lintHarness(result.spec).ok).toBe(true);
    });

    it('applies the autonomous bundle without approvals and previews before saving', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'build', spec());
        const harnesses = service(fake);
        const preview = await harnesses.applyPreset({ document: { scope: 'global', key: 'build' }, preset: 'autonomous' });
        expect(preview.saved).toBe(false);
        expect(preview.document.version).toBe(1);
        expect(preview.spec.tools.approval).toEqual([]);
        expect(preview.spec.maxSteps).toBe(400);

        const saved = await harnesses.applyPreset({ document: { scope: 'global', key: 'build' }, preset: 'autonomous', save: true });
        expect(saved.saved).toBe(true);
        expect(saved.document.version).toBe(2);
    });
});

describe('schema migration assistant', () => {
    const legacy = {
        name: 'Legacy Harness',
        phases: [
            {
                id: 'build',
                name: 'Build',
                prompt: 'Do it',
                toolAllowlist: ['read', 'write'],
                needs: ['plan'],
                maxSteps: 5,
                output: 'patch',
                stopWhen: 'tests pass',
            },
        ],
        toolAllowlist: ['read'],
        mcp: 'github',
        variables: { task: 'the thing' },
        budgets: { maxSteps: 50 },
    };

    it('detects legacy fields and proposes a deterministic migration', () => {
        const plan = planHarnessMigration(legacy, { key: 'legacy' });
        expect(plan.ok).toBe(true);
        expect(plan.spec?.id).toBe('legacy');
        expect(plan.spec?.version).toBe('1.0.0');
        expect(plan.spec?.maxSteps).toBe(50);
        expect(plan.spec?.mcp).toEqual(['github']);
        expect(plan.spec?.completion.requirePhases).toEqual(['build']);
        expect(plan.spec?.phases[0]).toMatchObject({ approval: 'none', budgets: { maxSteps: 5 }, outputContract: { format: 'patch' } });
        expect(plan.spec?.phases[0]!.requires).toEqual(['plan']);
        expect(plan.legacyFields).toEqual(expect.arrayContaining(['needs', 'output', 'stopWhen', 'toolAllowlist']));
        expect(plan.steps.map((step) => step.path)).toContain('phases.0.requires');
    });

    it('is idempotent: a normalized spec produces no further steps', () => {
        const first = planHarnessMigration(legacy, { key: 'legacy' });
        expect(first.spec).not.toBeNull();
        const second = planHarnessMigration(first.spec, { key: 'legacy' });
        expect(second.steps).toEqual([]);
        expect(second.ok).toBe(true);
    });

    it('previews and saves the migration as a new version', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'legacy', legacy);
        const harnesses = service(fake);
        const plan = await harnesses.migrationPlan({ scope: 'global', key: 'legacy' });
        expect(plan.migration.ok).toBe(true);

        const saved = await harnesses.migrationApply({ document: { scope: 'global', key: 'legacy' }, save: true });
        expect(saved.saved).toBe(true);
        expect(saved.document.version).toBe(2);
        expect(saved.applied).toContain('phases.0.tools');
    });
});

describe('conditional phases', () => {
    const conditionSpec = spec({
        phases: [
            { id: 'plan', name: 'Plan', prompt: 'Plan it.' },
            { id: 'review', name: 'Review', prompt: 'Review it.', when: 'context.eventKind == "pull_request"' },
            { id: 'ship', name: 'Ship', prompt: 'Ship it.', when: 'outputs.patch exists', requires: ['plan'] },
        ],
        completion: { requirePhases: ['plan'] },
    });

    it('evaluates the safe expression language', () => {
        expect(evaluateHarnessCondition('checks.lint == true and outputs.patch exists', { checks: { lint: true }, outputs: { patch: 'x' } }).value).toBe(true);
        expect(evaluateHarnessCondition('not context.risk == "high"', { context: { risk: 'low' } }).value).toBe(true);
        expect(evaluateHarnessCondition('context.labels contains "bug"', { context: { labels: ['bug', 'ui'] } }).value).toBe(true);
        expect(evaluateHarnessCondition('variables.count > 2 or checks.forced', { variables: { count: 1 }, checks: { forced: true } }).value).toBe(true);
        expect(evaluateHarnessCondition('', {}).value).toBe(true);
    });

    it('reports invalid expressions instead of evaluating them', () => {
        const invalid = evaluateHarnessCondition('nonsense(', {});
        expect(invalid.ok).toBe(false);
        expect(invalid.value).toBe(false);
        expect(validateHarnessCondition('context. == true')).not.toBeNull();
        expect(validateHarnessCondition('checks.build == true')).toBeNull();
    });

    it('lints an invalid condition as an error', () => {
        const report = lintHarness(spec({ phases: [{ id: 'work', name: 'Work', prompt: 'Do it.', when: 'context. ==' }] }));
        expect(report.ok).toBe(false);
        expect(report.errors.map((issue) => issue.code)).toContain('invalid_condition');
    });

    it('skips non-matching phases in simulation and reports why', () => {
        const simulation = simulateHarness(conditionSpec, { kind: 'issue' }, { outputs: { patch: 'diff' } });
        expect(simulation.plan.map((phase) => phase.phaseId)).toEqual(['plan', 'ship']);
        expect(simulation.skipped.map((phase) => phase.phaseId)).toEqual(['review']);
        expect(simulation.diagnostics.some((line) => line.includes('review'))).toBe(true);
    });

    it('marks the phase skipped in the execution profile and exposes it to the worker', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'build', conditionSpec);
        const harnesses = service(fake);
        const profile = await harnesses.buildProfile({
            document: { scope: 'global', key: 'build' },
            conditionContext: { context: { eventKind: 'issue' }, outputs: { patch: 'diff' } },
        });
        expect(profile.phases.find((phase) => phase.id === 'review')?.skipped).toBe(true);
        expect(profile.phases.find((phase) => phase.id === 'ship')?.skipped).toBe(false);
        expect(profile.warnings.some((line) => line.includes('will be skipped'))).toBe(true);

        const env = harnessPolicyEnv({ phases: profile.phases });
        expect(JSON.parse(env.AGENT_PHASE_SKIPPED!)).toEqual(['review']);
    });
});

describe('per-phase capabilities', () => {
    const capabilitySpec = spec({
        mcp: ['github', 'search'],
        skills: ['review', 'notes'],
        knowledge: { sources: ['kb'], query: '', maxChars: 1000 },
        phases: [
            {
                id: 'implement',
                name: 'Implement',
                prompt: 'Do it.',
                capabilities: { mcp: ['github'], skills: ['review'], knowledge: { query: 'deploy', maxChars: 500 } },
            },
        ],
    });

    it('narrows MCP and skills and overrides the knowledge query per phase', () => {
        const plan = resolvePhaseCapabilities(capabilitySpec, capabilitySpec.phases[0]!);
        expect(plan.mcp).toEqual(['github']);
        expect(plan.skills).toEqual(['review']);
        expect(plan.knowledge).toEqual({ sources: ['kb'], query: 'deploy', maxChars: 500 });
    });

    it('refuses a phase that asks for a capability the harness level did not grant', async () => {
        const conflicting = spec({
            mcp: ['github'],
            phases: [{ id: 'implement', name: 'Implement', prompt: 'Do it.', capabilities: { mcp: ['gitlab'], skills: [] } }],
        });
        expect(phaseCapabilityConflicts(conflicting)).toHaveLength(1);
        expect(lintHarness(conflicting).errors.map((issue) => issue.code)).toContain('phase_capability_conflict');

        const fake = new FakeDocuments();
        fake.seed('global', 'build', conflicting);
        const profile = await service(fake).buildProfile({ document: { scope: 'global', key: 'build' } });
        expect(profile.ok).toBe(false);
        expect(profile.refusal?.reasons.join(' ')).toContain('gitlab');
    });

    it('puts each phase capability set in the worker env', () => {
        const profile = harnessPolicyEnv({
            phases: [
                {
                    id: 'implement',
                    capabilities: { mcp: ['github'], skills: ['review'], knowledge: { sources: ['kb'], query: 'deploy', maxChars: 500 } },
                },
            ],
        });
        expect(JSON.parse(profile.AGENT_PHASE_CAPABILITIES!)).toEqual({
            implement: { mcp: ['github'], skills: ['review'], knowledge: { sources: ['kb'], query: 'deploy', maxChars: 500 } },
        });
    });
});

describe('harness health', () => {
    const healthy = spec({
        phases: [
            {
                id: 'implement',
                name: 'Implement',
                prompt: 'Do it.',
                outputContract: { format: 'json', fields: ['patch'], schema: '' },
                stopConditions: [{ kind: 'completion', value: 'tests pass', description: '' }],
            },
        ],
    });

    it('weights lint, eval, usage, canary and coverage with reasons and a trend', () => {
        const report = scoreHarnessHealth({
            spec: healthy,
            lint: { ok: true, errors: 0, warnings: 0 },
            conformance: { latestScore: 90, regressions: 0, runs: 4, delta: 10, points: [40, 80, 90] },
            usage: { jobs: 10, successRate: 0.9, meanEvalScore: 88 },
            canary: { configured: true, percentage: 20 },
        });
        expect(report.components.map((component) => component.id)).toEqual(['lint', 'conformance', 'usage', 'canary', 'coverage']);
        expect(report.components.find((component) => component.id === 'lint')?.score).toBe(100);
        expect(report.components.find((component) => component.id === 'conformance')?.score).toBe(90);
        expect(report.components.find((component) => component.id === 'canary')?.score).toBe(100);
        expect(report.components.find((component) => component.id === 'coverage')?.score).toBe(100);
        expect(report.reasons).toHaveLength(5);
        expect(report.trend.direction).toBe('up');
        expect(report.grade).toBe('healthy');
    });

    it('is honest about missing data instead of scoring zero', () => {
        const report = scoreHarnessHealth({ spec: spec(), lint: { ok: true, errors: 0, warnings: 2 } });
        expect(report.components.find((component) => component.id === 'conformance')?.score).toBe(50);
        expect(report.components.find((component) => component.id === 'usage')?.score).toBe(50);
        expect(report.components.find((component) => component.id === 'canary')?.score).toBe(75);
        expect(report.components.find((component) => component.id === 'lint')?.score).toBe(90);
        expect(report.grade).not.toBe('critical');
    });

    it('scores every harness in a scope, lowest first', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'good', healthy);
        fake.seed('global', 'thin', spec({ phases: [{ id: 'work', name: 'Work', prompt: 'Do it.' }] }));
        fake.seed('global', 'good', { runs: [{ at: '2026-01-01T00:00:00.000Z', documentVersion: 1, score: 100, total: 1, passed: 1, failed: 0, regressions: 0 }] }, 'harness-conformance');
        const report = await service(fake).health({ scope: 'global' });
        expect(report.harnesses).toHaveLength(2);
        expect(report.harnesses[0]!.health.score).toBeLessThanOrEqual(report.harnesses[1]!.health.score);
        expect(report.average).toBe(Math.round((report.harnesses[0]!.health.score + report.harnesses[1]!.health.score) / 2));
        expect((await service(fake).health({ scope: 'global', keys: ['good'] })).harnesses).toHaveLength(1);
    });
});
