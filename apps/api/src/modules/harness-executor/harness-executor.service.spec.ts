import { BadRequestException, ConflictException } from '@nestjs/common';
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

    async list(kind?: string, scope?: string): Promise<DocumentView[]> {
        return [...this.rows.values()]
            .map((versions) => [...versions].sort((a, b) => b.version - a.version)[0]!)
            .filter((row) => (!kind || row.kind === kind) && (!scope || row.scope === scope));
    }

    async put(kind: string, scope: string, key: string, data: Record<string, unknown>): Promise<DocumentView> {
        return this.seed(scope, key, data, { kind });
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

    it('exposes the five run capabilities and can read just the routed model', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, {
            mcp: ['github'],
            skills: ['release-notes'],
            knowledge: { sources: ['Team knowledge'], query: 'deploy', maxChars: 3000 },
            subagents: { enabled: true, max: 2, roles: ['issue_solver'] },
            model: { provider: 'anthropic', model: 'claude', reasoning: 'high' },
        });
        const service = serviceFor(fake);

        const profile = await service.buildProfile({ document: { scope: 'global', key: 'build' }, variables: { task: 'x' } });

        expect(profile.capabilities).toEqual({
            mcp: ['github'],
            skills: ['release-notes'],
            knowledge: { sources: ['Team knowledge'], query: 'deploy', maxChars: 3000 },
            subagents: { enabled: true, max: 2, roles: ['issue_solver'], budget: null },
            model: { provider: 'anthropic', model: 'claude', temperature: null, reasoning: 'high' },
        });
        expect(profile.systemPrompt).toContain('MCP servers: github');
        await expect(service.readModel({ scope: 'global', key: 'build' })).resolves.toEqual({
            provider: 'anthropic',
            model: 'claude',
            temperature: null,
            reasoning: 'high',
        });

        const report = await service.lint({ document: { scope: 'global', key: 'build' }, knownProviders: ['9router'] });
        expect(report.resolvedCapabilities.mcp).toEqual(['github']);
        expect(report.errors.some((issue) => issue.code === 'invalid_model')).toBe(true);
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

    it('lints tools, budgets, completion references and missing runtime features', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, {
            variables: [{ name: 'task', type: 'string', required: true }],
            maxSteps: 10,
            requiredCapabilities: ['feature:sandbox'],
            tools: { allow: ['ghost_tool', 'write_file'] },
            phases: [
                { id: 'plan', name: 'Plan', role: 'planner', prompt: 'Plan {{task}}', tools: { allow: ['ghost_tool'] }, budgets: { maxSteps: 50 } },
                { id: 'review', name: 'Review', role: 'reviewer', prompt: 'Review', tools: { allow: ['write_file'] }, requires: ['missing_phase'] },
            ],
            completion: { requirePhases: ['ghost_phase'], requireOutputs: [], criteria: [], verifyCommand: '' },
        });
        const service = serviceFor(fake);

        const report = await service.lint({
            document: { scope: 'global', key: 'build' },
            knownTools: ['read_file', 'write_file'],
            runtime: { features: [], tools: ['read_file'], providers: [] },
        });

        expect(report.ok).toBe(false);
        const codes = report.issues.map((issue) => issue.code);
        expect(codes).toContain('unknown_tool');
        expect(codes).toContain('budget_conflict');
        expect(codes).toContain('missing_phase_reference');
        expect(report.warnings.some((issue) => issue.code === 'unresolved_variable')).toBe(true);
        expect(report.capabilities).toMatchObject({
            checked: true,
            required: ['feature:sandbox'],
            satisfied: [],
        });
        expect(report.capabilities.missing.map((gap) => gap.capability)).toEqual(['feature:sandbox']);
    });

    it('clones a harness to a new key and scope but refuses a collision', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);

        const cloned = await service.clone({
            from: { scope: 'global', key: 'build' },
            to: { scope: 'team', key: 'build-copy' },
            name: 'Team build',
        });

        expect(cloned.key).toBe('build-copy');
        expect(cloned.scope).toBe('team');
        expect(cloned.version).toBe(1);
        expect(cloned.data).toMatchObject({ id: 'build-copy', name: 'Team build' });

        await expect(
            service.clone({ from: { scope: 'global', key: 'build' }, to: { scope: 'team', key: 'build-copy' } }),
        ).rejects.toBeInstanceOf(ConflictException);
        await expect(
            service.clone({ from: { scope: 'global', key: 'build' }, to: { scope: 'global', key: 'build' } }),
        ).rejects.toBeInstanceOf(ConflictException);
    });

    it('imports a validated harness and refuses to overwrite without permission', async () => {
        const fake = new FakeDocumentsService();
        const service = serviceFor(fake);

        const imported = await service.importDocument({ scope: 'team', key: 'imported', data: harness() });
        expect(imported.created).toBe(true);
        expect(imported.document.data.id).toBe('imported');

        await expect(service.importDocument({ scope: 'team', key: 'imported', data: harness() })).rejects.toBeInstanceOf(ConflictException);
        const overwritten = await service.importDocument({ scope: 'team', key: 'imported', data: harness(), overwrite: true });
        expect(overwritten.created).toBe(false);
        expect(overwritten.document.version).toBe(2);
    });

    it('simulates compilation with sample variables and exposes refusal reasons', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake);
        const service = serviceFor(fake);

        const refused = await service.simulateCompile({ document: { scope: 'global', key: 'build' } });
        expect(refused.profile.ok).toBe(false);
        expect(refused.profile.refusal?.missingVariables).toEqual(['task']);
        expect(refused.lint.document.key).toBe('build');

        const compiled = await service.simulateCompile({
            document: { scope: 'global', key: 'build' },
            variables: { task: 'fix login' },
            runtime: { features: [], tools: ['read_file', 'write_file', 'run_command'], providers: [] },
        });
        expect(compiled.profile.ok).toBe(true);
        expect(compiled.profile.systemPrompt).toContain('Plan fix login');
        expect([...compiled.profile.toolAllowlist].sort()).toEqual(['read_file', 'write_file']);
        expect(compiled.profile.budgets.maxSteps).toBe(15);
        expect(compiled.profile.completionChecks).toHaveLength(4);
    });

    it('diffs two stored versions in plain language', async () => {
        const fake = new FakeDocumentsService();
        seedBuild(fake, {}, { version: 1 });
        seedBuild(
            fake,
            {
                phases: [
                    { id: 'plan', name: 'Plan', role: 'planner', prompt: 'Plan {{task}} carefully', tools: { allow: ['read_file'] }, budgets: { maxSteps: 9 } },
                    { id: 'implement', name: 'Implement', role: 'implementer', prompt: 'Do {{task}}', requires: ['plan'], tools: { allow: ['read_file'] }, budgets: { maxSteps: 10 } },
                ],
                tools: { allow: ['read_file'], deny: ['git_push'] },
                completion: { requirePhases: ['implement'], requireOutputs: ['patch'], criteria: ['tests pass', 'docs updated'], verifyCommand: 'bun test' },
                metadata: { modelRouting: { default: 'cheap', byPhase: { plan: 'strong' } } },
            },
            { version: 2 },
        );
        const service = serviceFor(fake);

        const report = await service.diff(
            { scope: 'global', key: 'build', version: 1 },
            { scope: 'global', key: 'build', version: 2 },
        );

        expect(report.from.version).toBe(1);
        expect(report.to.version).toBe(2);
        expect(report.diff.identical).toBe(false);
        expect(report.summary).toEqual(
            expect.arrayContaining([
                'Completion check added: criterion "docs updated".',
                'Tools no longer allowed: write_file, run_command.',
                'Tools newly denied: git_push.',
                'Phase "plan" prompt changed (13 → 23 characters).',
                'Phase "plan" maxSteps changed from 5 to 9.',
            ]),
        );
    });
});
