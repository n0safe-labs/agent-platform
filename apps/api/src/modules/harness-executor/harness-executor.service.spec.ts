import { BadRequestException } from '@nestjs/common';
import { harnessLayerSchema, harnessSpecSchema, type HarnessLayerSpec } from '@agent-platform/api-contracts';
import { describe, expect, it } from 'vitest';
import type { DocumentsService, DocumentView } from '@/modules/documents/documents.service';
import { HarnessExecutorService } from './harness-executor.service';

class FakeDocumentsService {
    private readonly rows = new Map<string, DocumentView[]>();
    readonly calls: Array<{ kind: string; scope: string; key: string; version?: number }> = [];

    seed(scope: string, key: string, data: Record<string, unknown>, options: { kind?: string; version?: number } = {}): DocumentView {
        const kind = options.kind ?? 'harness';
        const id = `${kind}:${scope}:${key}`;
        const versions = this.rows.get(id) ?? [];
        const view: DocumentView = {
            id,
            kind,
            scope,
            key,
            version: options.version ?? (versions.at(-1)?.version ?? 0) + 1,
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
        this.calls.push({ kind, scope, key, version });
        const rows = this.rows.get(`${kind}:${scope}:${key}`) ?? [];
        const row = version ? rows.find((entry) => entry.version === version) : [...rows].sort((a, b) => b.version - a.version)[0];
        if (!row) throw new Error(`missing document ${kind}/${scope}/${key}@${version ?? 'current'}`);
        return row;
    }
}

function harness(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return harnessSpecSchema.parse({
        id: 'build',
        name: 'Build',
        version: '1.0.0',
        variables: [{ name: 'task', type: 'string', required: true }],
        phases: [
            { id: 'plan', name: 'Plan', role: 'planner', prompt: 'Plan {{task}}', tools: { allow: ['read_file'] }, budgets: { maxSteps: 5 } },
            {
                id: 'implement',
                name: 'Implement',
                role: 'implementer',
                prompt: 'Do {{task}}',
                requires: ['plan'],
                tools: { allow: ['read_file', 'write_file'] },
                budgets: { maxSteps: 10 },
            },
        ],
        tools: { allow: ['read_file', 'write_file', 'run_command'] },
        completion: { requirePhases: ['implement'], requireOutputs: ['patch'], criteria: ['tests pass'], verifyCommand: 'bun test' },
        metadata: { modelRouting: { default: 'cheap', byRole: { implementer: 'strong' } } },
        ...overrides,
    }) as unknown as Record<string, unknown>;
}

const serviceFor = (fake: FakeDocumentsService): HarnessExecutorService => new HarnessExecutorService(fake as unknown as DocumentsService);

const seedBuild = (fake: FakeDocumentsService, overrides: Record<string, unknown> = {}, options: { version?: number } = {}): void => {
    fake.seed('global', 'build', harness(overrides), options);
};

describe('HarnessExecutorService', () => {
    it('compiles the current harness document into an execution profile', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);

        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            jobId: 'job-1',
            variables: { task: 'fix login' },
            runtime: { features: ['streaming'], tools: [], providers: [] },
        });

        expect(profile.ok).toBe(true);
        expect(profile.refusal).toBeNull();
        expect(profile.document).toEqual({ kind: 'harness', scope: 'global', key: 'build', version: 1 });
        expect(profile.variant).toBe('a');
        expect(profile.ab).toBeNull();
        expect(profile.systemPrompt).toContain('Plan fix login');
        expect(profile.phases.map((phase) => phase.id)).toEqual(['plan', 'implement']);
        expect(profile.phases[0]!.gate.order).toBe(0);
        expect([...profile.toolAllowlist].sort()).toEqual(['read_file', 'write_file']);
        expect(profile.budgets.maxSteps).toBe(15);
        expect(profile.completionChecks).toHaveLength(4);
        expect(profile.variables).toEqual({ task: 'fix login' });
        expect(profile.phases.find((phase) => phase.id === 'implement')!.model).toBe('strong');
        expect(profile.phases.find((phase) => phase.id === 'plan')!.model).toBe('cheap');
    });

    it('pins a specific document version instead of reading the current one', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, { name: 'Old build' }, { version: 1 });
        seedBuild(fake, { name: 'New build' }, { version: 2 });
        const service = serviceFor(fake);

        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build', version: 1 },
            variables: { task: 'x' },
        });

        expect(fake.calls[0]).toEqual({ kind: 'harness', scope: 'global', key: 'build', version: 1 });
        expect(profile.document.version).toBe(1);
        expect(profile.systemPrompt).toContain('Old build');
        expect(profile.systemPrompt).not.toContain('New build');
    });

    it('merges inheritance layers by precedence and reports unknown phase dependencies', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);
        const layers: HarnessLayerSpec[] = harnessLayerSchema.array().parse([
            {
                layer: 'project',
                spec: {
                    phases: [{ id: 'implement', prompt: 'Do {{task}} with tests', budgets: { maxSteps: 2 } }],
                },
            },
            {
                layer: 'repository',
                spec: {
                    phases: [{ id: 'review', name: 'Review', role: 'reviewer', prompt: 'Review {{task}}', requires: ['missing'] }],
                },
            },
        ]);

        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'fix login' },
            layers,
        });

        expect(profile.layers).toEqual(['org', 'project', 'repository']);
        expect(profile.phases.map((phase) => phase.id)).toEqual(['plan', 'implement', 'review']);
        expect(profile.phases.find((phase) => phase.id === 'implement')!.prompt).toBe('Do fix login with tests');
        expect(profile.phases.find((phase) => phase.id === 'implement')!.budgets.maxSteps).toBe(2);
        expect(profile.budgets.maxSteps).toBe(7);
        expect(profile.warnings).toContain('phase "review" requires unknown phase "missing"');
    });

    it('refuses to run when a required variable is missing', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);

        const profile = await service.buildProfile({ document: { scope: 'global', key: 'build' } });

        expect(profile.ok).toBe(false);
        expect(profile.refusal?.missingVariables).toEqual(['task']);
        expect(profile.refusal?.reasons[0]).toContain('required variable');
        expect(profile.warnings.some((warning) => warning.includes('task'))).toBe(true);
    });

    it('refuses to run when a supplied variable has the wrong type', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);

        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 42 },
        });

        expect(profile.ok).toBe(false);
        expect(profile.refusal?.invalidVariables).toEqual(['task']);
        expect(profile.refusal?.missingVariables).toEqual([]);
    });

    it('assigns an A/B variant from the job id and reads that document', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, { metadata: { abPercentage: 100, abKey: 'build-b' } });
        fake.seed('global', 'build-b', harness({ name: 'Build B' }));
        const service = serviceFor(fake);

        const routed = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            jobId: 'job-1',
            variables: { task: 'x' },
        });

        expect(routed.variant).toBe('b');
        expect(routed.document.key).toBe('build-b');
        expect(routed.ab).toMatchObject({ jobId: 'job-1', percentage: 100, variant: 'b' });
        expect(routed.systemPrompt).toContain('Build B');

        const pinned = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            jobId: 'job-1',
            variables: { task: 'x' },
            ab: { percentage: 0 },
        });
        expect(pinned.variant).toBe('a');
        expect(pinned.document.key).toBe('build');

        const first = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            jobId: 'stable-job',
            variables: { task: 'x' },
            ab: { percentage: 50 },
        });
        const second = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            jobId: 'stable-job',
            variables: { task: 'x' },
            ab: { percentage: 50 },
        });
        expect(first.ab?.bucket).toBe(second.ab?.bucket);
        expect(first.variant).toBe(second.variant);
    });

    it('warns and stays on variant a when A/B routing has no job id', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, { metadata: { abPercentage: 100, abKey: 'build-b' } });
        fake.seed('global', 'build-b', harness({ name: 'Build B' }));
        const service = serviceFor(fake);

        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'x' },
        });

        expect(profile.variant).toBe('a');
        expect(profile.ab).toBeNull();
        expect(profile.warnings).toContain('A/B routing needs a job id; using variant a');
    });

    it('negotiates capabilities, suggests declared substitutes and refuses when required', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, { requiredCapabilities: ['feature:sandbox'] });
        const service = serviceFor(fake);

        const refused = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'x' },
            runtime: { features: ['streaming', 'container'], tools: [], providers: [] },
        });

        expect(refused.ok).toBe(false);
        expect(refused.missingCapabilities).toHaveLength(1);
        expect(refused.missingCapabilities[0]).toMatchObject({
            capability: 'feature:sandbox',
            kind: 'feature',
            substitutes: ['feature:container'],
            alternatives: ['feature:container', 'feature:isolation'],
        });
        expect(refused.refusal?.missingCapabilities).toHaveLength(1);

        const tolerated = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'x' },
            runtime: { features: ['streaming'], tools: [], providers: [] },
            requireCapabilities: false,
        });
        expect(tolerated.ok).toBe(true);
        expect(tolerated.missingCapabilities).toHaveLength(1);
        expect(tolerated.missingCapabilities[0]!.substitutes).toEqual([]);
    });

    it('reports a dependency cycle and still exposes every phase gate', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, {
            phases: [
                { id: 'a', name: 'A', prompt: 'A', requires: ['b'] },
                { id: 'b', name: 'B', prompt: 'B', requires: ['a'] },
            ],
        });
        const service = serviceFor(fake);

        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'x' },
        });

        expect(profile.gates).toHaveLength(2);
        expect(profile.warnings.some((warning) => warning.includes('cycle'))).toBe(true);
        expect(profile.phases.every((phase) => phase.gate.order >= 0)).toBe(true);
    });

    it('routes models per phase and role, with request overrides winning', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);

        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'x' },
            models: { byPhase: { plan: 'premium', ghost: 'unused' } },
        });

        expect(profile.modelRouting).toEqual({
            default: 'cheap',
            byPhase: { plan: 'premium', ghost: 'unused' },
            byRole: { implementer: 'strong' },
        });
        expect(profile.phases.find((phase) => phase.id === 'plan')!.model).toBe('premium');
        expect(profile.phases.find((phase) => phase.id === 'implement')!.model).toBe('strong');
        expect(profile.warnings).toContain('model routing names unknown phase "ghost"');
    });

    it('wraps the prompt for a job and splits the completion contract', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);
        const profile = await service.buildProfile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'fix login' },
        });

        const prompt = service.wrapJobPrompt(profile, {
            jobId: 'job-1',
            task: 'fix login',
            repositoryFullName: 'acme/app',
            eventKind: 'issue',
            projectInstructions: 'Use bun.',
        });

        expect(prompt).toContain(profile.systemPrompt);
        expect(prompt).toContain('## Job');
        expect(prompt).toContain('- task: fix login');
        expect(prompt).toContain('- repository: acme/app');
        expect(prompt).toContain('- event: issue');
        expect(prompt).toContain('Use bun.');

        expect(service.buildCompletionContract(profile)).toEqual({
            checks: profile.completionChecks,
            requiredPhases: ['implement'],
            requiredOutputs: ['patch'],
            criteria: ['tests pass'],
            verifyCommand: 'bun test',
        });
    });

    it('rejects a document that is not a valid harness spec', async () => {
        const fake = new FakeDocumentsService();
        fake.seed('global', 'build', { id: 'broken' });
        const service = serviceFor(fake);

        await expect(
            service.buildProfile({ document: { scope: 'global', key: 'build' }, variables: { task: 'x' } }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});
