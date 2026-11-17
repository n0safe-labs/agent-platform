import { describe, expect, it } from 'vitest';
import { codeLocation, policyFacts, runtimeFacts, scopeEnvironments, scopeKnowledge, type CodeLocation } from './project-facts';
import type { Binding, Config, Platform, Target } from './types';

const target: Target = { platform: 'github', id: 'acme/app', label: 'acme/app', platformName: 'GitHub', defaultBranch: 'main' };

const config = (over: Partial<Config> = {}) =>
    ({
        enabled: true,
        roles: ['issue_solver'],
        allowMention: true,
        allowLabel: true,
        allowAssignment: true,
        triggerOnIssueOpened: false,
        autoReviewPullRequests: false,
        followReplies: false,
        agentProvider: 'copilot-cli',
        agentModel: null,
        harness: null,
        harnessDocument: null,
        harnessDocumentVersion: null,
        allowedProviders: [],
        allowedModels: [],
        toolPreset: 'full',
        mcpServers: {},
        maxSteps: 200,
        jobTimeoutSeconds: 900,
        maxConcurrentJobs: 1,
        autonomy: 'interactive',
        allowAccessRequests: false,
        ...over,
    }) as Config;

const setting = (over: Record<string, unknown>) => ({ key: '', group: '', label: '', help: '', type: 'select', value: '', source: 'default', inherited: { value: '', source: 'default' }, default: '', env: null, envSet: false, scopes: [], requires: null, options: null, optionsError: null, number: null, list: null, allowEmpty: false, updatedBy: null, updatedAt: null, ...over });

const settings = (entries: unknown[]) => ({ scope: 'github:acme/app', groups: [{ name: 'x', settings: entries }], projects: [], projectsError: null }) as never;

describe('codeLocation', () => {
    it('prefers an enabled binding over the platform hosting code', () => {
        const binding = { id: 'b', sourcePlugin: 'github', sourceScope: 'acme/app', codePlugin: 'gitlab', codeRepository: 'group/app', baseBranch: null, enabled: true, updatedAt: '' } as Binding;
        expect(codeLocation(target, binding, { provides: ['work-source', 'code-host'] } as Platform)).toMatchObject({ mode: 'bound', plugin: 'gitlab', repository: 'group/app' });
    });

    it('reports a turned-off binding as no repository, not as itself', () => {
        const binding = { id: 'b', sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', codeRepository: 'acme/app', baseBranch: null, enabled: false, updatedAt: '' } as Binding;
        const where = codeLocation({ ...target, platform: 'jira' }, binding, { provides: ['work-source'] } as Platform);
        expect(where.mode).toBe('none');
        expect(where.label).toBe('Binding turned off');
    });

    it('uses the project itself only when the platform hosts code', () => {
        expect(codeLocation(target, undefined, { provides: ['code-host'] } as Platform).mode).toBe('self');
        expect(codeLocation(target, undefined, { provides: ['work-source'] } as Platform).label).toBe('No repository connected');
    });
});

describe('policyFacts', () => {
    it('marks untouched defaults as inheriting rather than inventing a project override', () => {
        const facts = policyFacts(config(), [], undefined);
        expect(facts.find((fact) => fact.key === 'steps')).toMatchObject({ source: 'default', value: '200 model calls per run' });
        expect(facts.find((fact) => fact.key === 'autonomy')?.source).toBe('default');
        expect(facts.find((fact) => fact.key === 'tools')?.source).toBe('default');
    });

    it('marks changed values as project overrides', () => {
        const facts = policyFacts(config({ maxSteps: 60, autonomy: 'autonomous', roles: ['issue_solver', 'code_reviewer'], mcpServers: { docs: {} } }), [], undefined);
        expect(facts.find((fact) => fact.key === 'steps')?.source).toBe('project');
        expect(facts.find((fact) => fact.key === 'autonomy')?.value).toContain('Fully autonomous');
        expect(facts.find((fact) => fact.key === 'roles')?.source).toBe('project');
        expect(facts.find((fact) => fact.key === 'tools')?.source).toBe('project');
    });

    it('shows settings provenance from the settings scope', () => {
        const facts = policyFacts(
            config(),
            [],
            settings([
                setting({ key: 'agents.autoApprove', value: ['budget'], source: 'global', options: [{ value: 'budget', label: 'More steps or minutes' }] }),
                setting({ key: 'web.mode', value: 'allowlist', source: 'default', options: [{ value: 'allowlist', label: 'Allowlist' }] }),
            ]),
        );
        expect(facts.find((fact) => fact.key === 'auto-approve')).toMatchObject({ source: 'global', value: 'More steps or minutes' });
        expect(facts.find((fact) => fact.key === 'web')).toMatchObject({ source: 'default', value: 'Allowlist' });
    });

    it('says not configured when no setting exists', () => {
        const facts = policyFacts(config(), [], undefined);
        expect(facts.find((fact) => fact.key === 'web')).toMatchObject({ source: 'unset', value: 'Not configured' });
    });
});

describe('runtimeFacts', () => {
    it('labels an absent model and harness as inherited, never as empty', () => {
        const facts = runtimeFacts(config(), (id) => id);
        expect(facts.find((fact) => fact.key === 'model')?.value).toBe('Inherits default');
        expect(facts.find((fact) => fact.key === 'harness')?.source).toBe('default');
        expect(facts.find((fact) => fact.key === 'harness-document')?.value).toBe('Not configured');
    });
});

describe('scope helpers', () => {
    it('splits own knowledge sources from the global ones every project inherits', () => {
        const sources = [
            { id: 'a', scope: 'github:acme/app', name: 'Wiki' },
            { id: 'b', scope: 'global', name: 'Handbook' },
            { id: 'c', scope: 'jira:PROJ', name: 'Other' },
        ] as never;
        expect(scopeKnowledge(sources, 'github:acme/app')).toMatchObject({ own: [{ id: 'a' }], shared: [{ id: 'b' }] });
    });

    it('matches environments registered directly or applying to the project or its repository', () => {
        const environments = [
            { id: 'direct', scope: 'github:acme/app', appliesTo: [] },
            { id: 'repo', scope: 'global', appliesTo: ['repo:github:acme/app'] },
            { id: 'other', scope: 'jira:PROJ', appliesTo: [] },
            { id: 'shared', scope: 'global', appliesTo: [] },
        ] as never;
        const code: CodeLocation = { mode: 'self', plugin: 'github', repository: 'acme/app', label: 'This project' };
        expect(scopeEnvironments(environments, ['github:acme/app', 'repo:github:acme/app']).map((entry) => entry.id)).toEqual(['direct', 'repo', 'shared']);
        expect(code.mode).toBe('self');
    });
});
