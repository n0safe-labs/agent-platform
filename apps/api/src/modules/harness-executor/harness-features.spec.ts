import {
    assignHarnessCanary,
    harnessApprovalMatrix,
    harnessSpecSchema,
    matchesToolPattern,
    resolveEnvironmentDependencies,
    resolveToolApproval,
    runHarnessSampleSuite,
    selectHarnessHooks,
    validateHarnessOutput,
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
        if (!row) throw new Error(`missing document ${kind}/${scope}/${key}`);
        return row;
    }

    async list(): Promise<DocumentView[]> {
        return [...this.rows.values()].flat();
    }

    async put(kind: string, scope: string, key: string, data: Record<string, unknown>): Promise<DocumentView> {
        return this.seed(scope, key, data, kind);
    }
}

const service = (fake: FakeDocuments) => new HarnessExecutorService(fake as unknown as DocumentsService);

function spec(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return harnessSpecSchema.parse({
        id: 'build',
        name: 'Build',
        version: '1.0.0',
        variables: [{ name: 'task', type: 'string', required: true }],
        phases: [{ id: 'implement', name: 'Implement', role: 'implementer', prompt: 'Do {{task}}', tools: { allow: ['write_file'] } }],
        completion: { requirePhases: ['implement'], criteria: ['done'] },
        ...overrides,
    }) as unknown as Record<string, unknown>;
}

describe('harness approval policy', () => {
    it('matches glob tools and lets the phase override the harness', () => {
        const parsed = harnessSpecSchema.parse({
            id: 'a',
            name: 'A',
            version: '1.0.0',
            tools: { approval: [{ tool: 'write_*', mode: 'after' }, { tool: 'shell', mode: 'before' }] },
            phases: [{ id: 'p', name: 'P', prompt: 'x', tools: { approval: [{ tool: 'write_file', mode: 'before' }] } }],
            completion: { requirePhases: ['p'] },
        });
        expect(matchesToolPattern('write_*', 'write_file')).toBe(true);
        expect(resolveToolApproval(parsed, parsed.phases[0]!, 'write_file').mode).toBe('before');
        expect(resolveToolApproval(parsed, parsed.phases[0]!, 'shell').mode).toBe('before');
        expect(resolveToolApproval(parsed, parsed.phases[0]!, 'read_file').mode).toBe('none');
        expect(harnessApprovalMatrix(parsed)).toEqual([
            { tool: 'shell', mode: 'before' },
            { tool: 'write_*', mode: 'after' },
            { tool: 'write_file', mode: 'before' },
        ]);
    });
});

describe('harness hooks', () => {
    it('selects enabled hooks by event and tool glob', () => {
        const parsed = harnessSpecSchema.parse({
            id: 'h',
            name: 'H',
            version: '1.0.0',
            hooks: [
                { id: 'lint', event: 'after_tool', tools: ['write_*'], command: 'bun run lint', enabled: true },
                { id: 'off', event: 'after_tool', tools: [], command: 'true', enabled: false },
            ],
            completion: {},
        });
        expect(selectHarnessHooks(parsed, 'after_tool', 'write_file').map((hook) => hook.id)).toEqual(['lint']);
        expect(selectHarnessHooks(parsed, 'before_tool', 'write_file')).toEqual([]);
    });
});

describe('harness output contract', () => {
    it('validates JSON fields and a schema subset, and reports the problems for repair', () => {
        const contract = { format: 'json' as const, fields: ['patch'], schema: JSON.stringify({ type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } }) };
        expect(validateHarnessOutput('{"patch":"x","ok":true}', contract)).toEqual({ ok: true, problems: [] });
        const broken = validateHarnessOutput('{"patch":"x","ok":"yes"}', contract);
        expect(broken.ok).toBe(false);
        expect(broken.problems).toEqual(expect.arrayContaining(['$.ok must be boolean, got string']));
        expect(validateHarnessOutput('not json', contract).problems).toEqual(['the output must be valid JSON']);
    });

    it('requires a unified diff for patch output', () => {
        expect(validateHarnessOutput('diff --git a/x b/x', { format: 'patch', fields: [], schema: '' }).ok).toBe(true);
        expect(validateHarnessOutput('just words', { format: 'patch', fields: [], schema: '' }).ok).toBe(false);
    });
});

describe('harness environment dependencies', () => {
    it('attaches running services, marks stopped ones for start and refuses missing required ones', () => {
        const resolution = resolveEnvironmentDependencies(
            [
                { name: 'db', kind: 'postgres', required: true },
                { name: 'cache', kind: 'redis', required: true },
                { name: 'browser', kind: 'browser', required: false },
            ],
            [
                { name: 'db', kind: 'postgres', url: 'postgres://db', status: 'running' },
                { name: 'cache', kind: 'redis', status: 'stopped' },
            ],
        );
        expect(resolution.attach.map((service) => service.name)).toEqual(['db']);
        expect(resolution.start.map((service) => service.name)).toEqual(['cache']);
        expect(resolution.skipped.map((dependency) => dependency.name)).toEqual(['browser']);
        expect(resolution.refused).toBe(false);
        expect(resolveEnvironmentDependencies([{ name: 'nope', kind: 'postgres', required: true }], []).refused).toBe(true);
    });
});

describe('harness canary rollout', () => {
    it('assigns the same lane for the same job id and is deterministic at the edges', () => {
        expect(assignHarnessCanary('job-1', 0).lane).toBe('control');
        expect(assignHarnessCanary('job-1', 100).lane).toBe('canary');
        expect(assignHarnessCanary('job-1', 37)).toEqual(assignHarnessCanary('job-1', 37));
    });

    it('falls back to the control document when the canary refuses', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'build', spec({ metadata: { canaryPercentage: 100, canaryKey: 'canary' } }));
        fake.seed(
            'global',
            'canary',
            spec({
                name: 'Canary',
                variables: [
                    { name: 'task', type: 'string', required: true },
                    { name: 'secret', type: 'string', required: true },
                ],
                phases: [{ id: 'implement', name: 'Implement', prompt: 'Do {{task}} {{secret}}' }],
            }),
        );

        const profile = await service(fake).buildProfile({ document: { scope: 'global', key: 'build' }, jobId: 'job-1', variables: { task: 'x' }, canary: {} });
        expect(profile.canary).toMatchObject({ lane: 'canary' });
        expect(profile.canary?.fallbackReason).toContain('required variable');
        expect(profile.document.key).toBe('build');
        expect(profile.systemPrompt).toContain('Build');
    });
});

describe('phase model routing', () => {
    it('reads provider/model/temperature from the phase and keeps the legacy model string', async () => {
        const fake = new FakeDocuments();
        fake.seed(
            'global',
            'build',
            spec({
                phases: [
                    {
                        id: 'implement',
                        name: 'Implement',
                        prompt: 'Do {{task}}',
                        model: { provider: 'anthropic', model: 'claude-sonnet', temperature: 0.2 },
                    },
                ],
            }),
        );
        const profile = await service(fake).buildProfile({ document: { scope: 'global', key: 'build' }, variables: { task: 'x' } });
        expect(profile.phases[0]!.model).toBe('claude-sonnet');
        expect(profile.phases[0]!.modelConfig).toEqual({ provider: 'anthropic', model: 'claude-sonnet', temperature: 0.2, reasoning: null });
        expect(profile.phases[0]!.systemPrompt).toContain('model claude-sonnet');
    });
});

describe('harness conformance suite', () => {
    it('scores recorded samples and reports a regression', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'build', spec());
        fake.seed(
            'global',
            'samples',
            {
                samples: [
                    { name: 'compiles', variables: { task: 'x' }, expected: { compileOk: true, lintOk: true, phaseIds: ['implement'] }, previousStatus: 'passed' },
                    { name: 'was passing but now misses a variable', variables: {}, expected: { compileOk: true }, previousStatus: 'passed' },
                ],
            },
            'harness-sample',
        );
        const report = await service(fake).runConformance({ document: { scope: 'global', key: 'build' }, sampleDocuments: [{ scope: 'global', key: 'samples' }] });
        expect(report.total).toBe(2);
        expect(report.passed).toBe(1);
        expect(report.score).toBe(50);
        expect(report.regressions).toEqual(['was passing but now misses a variable']);
    });

    it('runs inline samples through the shared pure suite', () => {
        const parsed = harnessSpecSchema.parse(spec());
        const [result] = runHarnessSampleSuite(parsed, [{ name: 'inline', variables: { task: 'x' }, expected: { compileOk: true } }]);
        expect(result!.passed).toBe(true);
    });
});

describe('harness config import', () => {
    it('turns AGENTS.md and cursor rules into a draft without saving', async () => {
        const fake = new FakeDocuments();
        const imported = await service(fake).importConfig({
            files: [
                { path: 'AGENTS.md', content: '# Plan\nRead the code and describe the change.\n\n# Implement\nFix it and run the tests.' },
                { path: '.cursor/rules/style.mdc', content: 'Prefer small edits and run lint before finishing.' },
            ],
        });
        expect(imported.draft.phases.map((phase) => phase.id)).toEqual(['plan', 'implement']);
        expect(imported.draft.tools.allow).toEqual(expect.arrayContaining(['read_file', 'run_tests']));
        expect(imported.sources.map((source) => source.kind)).toEqual(['agents', 'cursor']);
        expect(imported.preview).toContain('Harness:');
        expect(await fake.list()).toEqual([]);
    });
});

describe('environment negotiation through the executor', () => {
    it('refuses clearly when a required service is missing', async () => {
        const fake = new FakeDocuments();
        fake.seed('global', 'build', spec({ environments: [{ name: 'db', kind: 'postgres', required: true }] }));
        const profile = await service(fake).buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'x' },
            environmentServices: [],
        });
        expect(profile.environments?.refused).toBe(true);
        expect(profile.refusal?.reasons.join(' ')).toContain('"db"');
    });

    it('hands the native loop phase models, approvals, hooks and the required environments', async () => {
        const { harnessPolicyEnv } = await import('./harness-executor.env');
        const env = harnessPolicyEnv(
            {
                phases: [
                    {
                        id: 'implement',
                        modelConfig: { provider: 'anthropic', model: 'claude-sonnet', temperature: 0.2, reasoning: null },
                        outputContract: { format: 'json', fields: ['patch'], schema: '' },
                    },
                ],
                approvals: [{ tool: 'write_*', mode: 'before' }],
                hooks: [{ id: 'lint', event: 'after_tool', tools: ['write_*'], command: 'bun run lint', timeoutMs: 1000, enabled: true }],
                environments: { attach: [], start: [], missing: [{ name: 'db', kind: 'postgres', required: true }] },
            },
            { hooksAllowed: true },
        );
        expect(JSON.parse(env.AGENT_PHASE_MODELS!)).toEqual({ implement: { model: 'claude-sonnet', temperature: 0.2 } });
        expect(JSON.parse(env.AGENT_TOOL_APPROVALS!)).toEqual([{ tool: 'write_*', mode: 'before' }]);
        expect(env.AGENT_HARNESS_HOOKS_ENABLED).toBe('1');
        expect(JSON.parse(env.AGENT_OUTPUT_CONTRACT!)).toMatchObject({ format: 'json', fields: ['patch'] });
        expect(JSON.parse(env.AGENT_HARNESS_ENVIRONMENTS_REQUIRED!)).toEqual([{ name: 'db', kind: 'postgres' }]);
    });
});
