import { describe, expect, it } from 'vitest';
import { applySnapshot, checkEligibility, policyFromConfig, resolvePolicy, restrictionsOf, rolesFor, type EffectivePolicy, type ProjectOverlay } from './policy';

const base = (patch: Partial<EffectivePolicy> = {}): EffectivePolicy => ({ ...policyFromConfig({ enabled: true, roles: ['issue_solver', 'code_reviewer', 'issue_triage'] }), ...patch });
const overlay = (projectId: string, overrides: ProjectOverlay['overrides'], enabled = true): ProjectOverlay => ({ projectId, title: `Board ${projectId}`, enabled, overrides });

describe('policyFromConfig', () => {
    it('is disabled without a config (nothing runs unless turned on)', () => {
        expect(policyFromConfig(null).enabled).toBe(false);
    });
    it('drops unknown roles and kinds instead of trusting stored text', () => {
        const policy = policyFromConfig({ enabled: true, roles: ['issue_solver', 'root'], targetKinds: ['issue', 'repo'], followUp: 'shout' });
        expect(policy.roles).toEqual(['issue_solver']);
        expect(policy.targetKinds).toEqual(['issue']);
        expect(policy.followUp).toBe('status');
    });
});

describe('resolvePolicy (overlays only narrow)', () => {
    it('is the repository policy when there are no overlays', () => {
        const policy = base();
        expect(resolvePolicy(policy, [])).toEqual(policy);
    });
    it('intersects roles and kinds', () => {
        const out = resolvePolicy(base(), [overlay('a', { roles: ['code_reviewer', 'issue_solver'], targetKinds: ['issue'] })]);
        expect(out.roles).toEqual(['issue_solver', 'code_reviewer']);
        expect(out.targetKinds).toEqual(['issue']);
    });
    it('a project cannot grant a role the repository does not allow', () => {
        const out = resolvePolicy(base({ roles: ['issue_solver'] }), [overlay('a', { roles: ['issue_solver', 'code_reviewer'] })]);
        expect(out.roles).toEqual(['issue_solver']);
    });
    it('a project cannot turn on what the repository turned off', () => {
        const out = resolvePolicy(base({ createIssues: false, publishDraftPr: false, allowMention: false }), [overlay('a', { createIssues: true, publishDraftPr: true, allowMention: true })]);
        expect(out.createIssues).toBe(false);
        expect(out.publishDraftPr).toBe(false);
        expect(out.allowMention).toBe(false);
    });
    it('a disabled project disables the item', () => {
        expect(resolvePolicy(base(), [overlay('a', {}, false)]).enabled).toBe(false);
    });
    it('accumulates blocked and required labels', () => {
        const out = resolvePolicy(base({ blockLabels: ['wip'], requireLabels: ['bot'] }), [overlay('a', { blockLabels: ['hold'], requireLabels: ['ready'] })]);
        expect(out.blockLabels).toEqual(['wip', 'hold']);
        expect(out.requireLabels).toEqual(['bot', 'ready']);
    });
    it('takes the lowest limits and the quietest follow-up', () => {
        const out = resolvePolicy(base({ createIssues: true, createSubAgents: true, maxSubAgents: 5, jobTimeoutSeconds: 1800, followUp: 'detailed' }), [
            overlay('a', { maxSubAgents: 2, jobTimeoutSeconds: 900 }),
            overlay('b', { followUp: 'off' }),
        ]);
        expect(out.maxSubAgents).toBe(2);
        expect(out.jobTimeoutSeconds).toBe(900);
        expect(out.followUp).toBe('off');
    });
    it('daily limits: the narrowest non-zero limit wins, and 0 stays unlimited', () => {
        expect(resolvePolicy(base({ dailyJobLimit: 50 }), [overlay('a', { dailyJobLimit: 10 }), overlay('b', { dailyJobLimit: 20 })]).dailyJobLimit).toBe(10);
        expect(resolvePolicy(base({ dailyJobLimit: 5 }), [overlay('a', { dailyJobLimit: 10 })]).dailyJobLimit).toBe(5);
        expect(resolvePolicy(base({ dailyJobLimit: 0 }), [overlay('a', { dailyJobLimit: 10 })]).dailyJobLimit).toBe(10);
        expect(resolvePolicy(base({ dailyJobLimit: 0 }), [overlay('a', {})]).dailyJobLimit).toBe(0);
    });
    it('sub-agents need follow-up issues', () => {
        const out = resolvePolicy(base({ createIssues: true, createSubAgents: true, maxSubAgents: 3 }), [overlay('a', { createIssues: false })]);
        expect(out.createSubAgents).toBe(false);
        expect(out.maxSubAgents).toBe(0);
    });
    it('the first project by id picks the provider, whatever the order the host listed them in', () => {
        const a = overlay('a', { agentProvider: '9router', agentModel: 'combo-1' });
        const b = overlay('b', { agentProvider: 'codex-cli' });
        expect(resolvePolicy(base(), [b, a]).agentProvider).toBe('9router');
        expect(resolvePolicy(base(), [a, b]).agentModel).toBe('combo-1');
    });
    it('records which projects applied', () => {
        expect(resolvePolicy(base(), [overlay('a', {})]).appliedProjects).toEqual([{ id: 'a', title: 'Board a' }]);
    });
});

describe('checkEligibility', () => {
    const issue = { kind: 'issue' as const, labels: [] as string[] };
    it('refuses when disabled', () => {
        expect(checkEligibility(base({ enabled: false }), issue)).toMatchObject({ ok: false, code: 'disabled' });
    });
    it('refuses kinds the policy excludes', () => {
        expect(checkEligibility(base({ targetKinds: ['issue'] }), { kind: 'pull_request', labels: [] })).toMatchObject({ ok: false, code: 'kind' });
    });
    it('refuses disabled triggers but not other ways in', () => {
        const policy = base({ allowMention: false });
        expect(checkEligibility(policy, { ...issue, trigger: 'mention' })).toMatchObject({ ok: false, code: 'trigger' });
        expect(checkEligibility(policy, { ...issue, trigger: 'label' })).toEqual({ ok: true });
        expect(checkEligibility(policy, { ...issue, trigger: 'manual' })).toEqual({ ok: true });
    });
    it('blocked labels win, case-insensitively', () => {
        expect(checkEligibility(base({ blockLabels: ['WIP'] }), { ...issue, labels: ['wip'] })).toMatchObject({ ok: false, code: 'blocked-label' });
    });
    it('required labels: any one is enough, none is a refusal', () => {
        const policy = base({ requireLabels: ['bot', 'agent'] });
        expect(checkEligibility(policy, { ...issue, labels: ['Agent'] })).toEqual({ ok: true });
        expect(checkEligibility(policy, { ...issue, labels: ['bug'] })).toMatchObject({ ok: false, code: 'missing-label' });
    });
    it('refuses a role the policy does not allow for the kind', () => {
        const policy = base({ roles: ['issue_solver'] });
        expect(checkEligibility(policy, { kind: 'pull_request', labels: [] })).toMatchObject({ ok: false, code: 'role' });
        expect(checkEligibility(policy, issue, 'issue_triage')).toMatchObject({ ok: false, code: 'role' });
        expect(checkEligibility(policy, issue, 'issue_solver')).toEqual({ ok: true });
    });
    it('names the project in the reason', () => {
        const policy = resolvePolicy(base(), [overlay('a', { targetKinds: ['pull_request'] })]);
        const result = checkEligibility(policy, issue);
        expect(result.ok === false && result.reason).toContain('Board a');
    });
});

describe('rolesFor', () => {
    it('maps kinds to the roles that can serve them', () => {
        expect(rolesFor(base(), 'pull_request')).toEqual(['code_reviewer']);
        expect(rolesFor(base(), 'issue')).toEqual(['issue_solver', 'issue_triage']);
    });
});

describe('tool, web and capability restrictions', () => {
    it('intersects allow-lists and accumulates deny-lists', () => {
        const out = resolvePolicy(
            base({ allowedTools: ['read_file', 'write_file', 'run_command'], blockedTools: ['delete_file'], allowedWebHosts: ['pypi.org', 'npmjs.com'], allowedCapabilities: ['web_host', 'budget'] }),
            [
                overlay('a', { allowedTools: ['read_file', 'search'], blockedTools: ['run_command'], allowedWebHosts: ['NPMJS.com'], allowedCapabilities: ['web_host'] }),
                overlay('b', { blockedTools: ['write_file'] }),
            ],
        );
        expect(out.allowedTools).toEqual(['read_file']);
        expect(out.blockedTools).toEqual(['delete_file', 'run_command', 'write_file']);
        expect(out.allowedWebHosts).toEqual(['npmjs.com']);
        expect(out.allowedCapabilities).toEqual(['web_host']);
    });

    it('a project cannot widen an allow-list the repository set, and disjoint lists allow nothing', () => {
        expect(resolvePolicy(base({ allowedTools: ['read_file'] }), [overlay('a', { allowedTools: ['read_file', 'write_file', 'run_command'] })]).allowedTools).toEqual(['read_file']);
        expect(resolvePolicy(base({ allowedTools: ['read_file'] }), [overlay('a', { allowedTools: ['run_command'] })]).allowedTools).toEqual(['\u0000none']);
    });

    it('reads restrictions out of a stored snapshot, ignoring junk', () => {
        expect(restrictionsOf({ allowedTools: ['read_file', 3, ''], blockedTools: ['run_command'], allowedWebHosts: ['PyPI.org'], allowedCapabilities: ['web_host'] })).toEqual({
            allowedTools: ['read_file'],
            blockedTools: ['run_command'],
            allowedWebHosts: ['pypi.org'],
            allowedCapabilities: ['web_host'],
        });
        expect(restrictionsOf(null)).toEqual({ allowedTools: [], blockedTools: [], allowedWebHosts: [], allowedCapabilities: [] });
        expect(restrictionsOf({ allowedTools: 'read_file' }).allowedTools).toEqual([]);
    });
});


describe('applySnapshot', () => {
    const config = { publishDraftPr: true, createIssues: true, createSubAgents: true, maxSubAgents: 5 };
    it('returns the config untouched without a snapshot', () => {
        expect(applySnapshot(config, null)).toEqual(config);
        expect(applySnapshot(null, { createIssues: false })).toBeNull();
    });
    it('only ever narrows', () => {
        const out = applySnapshot(config, { publishDraftPr: false, createSubAgents: true, maxSubAgents: 2 });
        expect(out).toEqual({ publishDraftPr: false, createIssues: true, createSubAgents: true, maxSubAgents: 2 });
        expect(applySnapshot({ ...config, createIssues: false }, { createIssues: true })?.createIssues).toBe(false);
    });
});
