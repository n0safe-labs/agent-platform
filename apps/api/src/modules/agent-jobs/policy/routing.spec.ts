import { describe, expect, it } from 'vitest';
import { describeRule, routeProvider, ruleMatches, type RoutingRule, type RoutingSubject } from './routing';

const rule = (id: string, over: Partial<RoutingRule> = {}): RoutingRule => ({
    id,
    position: 0,
    name: id,
    enabled: true,
    sourcePlugin: null,
    scopePattern: null,
    codePlugin: null,
    repositoryPattern: null,
    roles: [],
    kinds: [],
    labels: [],
    agentProvider: 'p-' + id,
    agentModel: null,
    ...over,
});

const subject: RoutingSubject = { sourcePlugin: 'github', scope: 'acme/deployer', codePlugin: 'github', repository: 'acme/deployer', role: 'issue_solver', kind: 'issue', labels: ['Bug', 'infra'] };

describe('AI routing rules', () => {
    it('an empty rule matches everything', () => expect(ruleMatches(rule('a'), subject)).toBe(true));

    it('"repo deployer on github uses 9router"', () => {
        const r = rule('deployer', { sourcePlugin: 'github', repositoryPattern: 'acme/deployer', agentProvider: '9router', agentModel: 'combo-1' });
        expect(routeProvider([r], subject)).toMatchObject({ agentProvider: '9router', agentModel: 'combo-1' });
        expect(routeProvider([r], { ...subject, scope: 'acme/other', repository: 'acme/other' })).toBeNull();
        expect(routeProvider([r], { ...subject, sourcePlugin: 'jira' })).toBeNull();
    });

    it('matches the work scope and the code repository independently (a Jira ticket solved on GitHub)', () => {
        const jira: RoutingSubject = { ...subject, sourcePlugin: 'jira', scope: 'PROJ', codePlugin: 'github', repository: 'acme/app' };
        expect(ruleMatches(rule('x', { sourcePlugin: 'jira', scopePattern: 'PROJ' }), jira)).toBe(true);
        expect(ruleMatches(rule('x', { sourcePlugin: 'jira', scopePattern: 'OTHER' }), jira)).toBe(false);
        expect(ruleMatches(rule('x', { codePlugin: 'github', repositoryPattern: 'acme/*' }), jira)).toBe(true);
        expect(ruleMatches(rule('x', { codePlugin: 'gitlab' }), jira)).toBe(false);
    });

    it('the first enabled rule by position wins; disabled rules are skipped; ties are deterministic', () => {
        const rules = [rule('b', { position: 1 }), rule('a', { position: 1 }), rule('first', { position: 0, enabled: false }), rule('z', { position: 5 })];
        expect(routeProvider(rules, subject)?.id).toBe('a');
        expect(routeProvider([rule('late', { position: 9, roles: ['code_reviewer'] }), rule('ok', { position: 10 })], subject)?.id).toBe('ok');
    });

    it('filters by role, kind and labels (any of, case-insensitive)', () => {
        expect(ruleMatches(rule('r', { roles: ['issue_solver', 'issue_triage'] }), subject)).toBe(true);
        expect(ruleMatches(rule('r', { roles: ['code_reviewer'] }), subject)).toBe(false);
        expect(ruleMatches(rule('k', { kinds: ['pull_request'] }), subject)).toBe(false);
        expect(ruleMatches(rule('l', { labels: ['bug'] }), subject)).toBe(true);
        expect(ruleMatches(rule('l', { labels: ['docs', 'INFRA'] }), subject)).toBe(true);
        expect(ruleMatches(rule('l', { labels: ['docs'] }), subject)).toBe(false);
        expect(ruleMatches(rule('r', { roles: ['issue_solver'] }), { ...subject, role: undefined })).toBe(false);
    });

    it('describes what a rule matches', () => {
        expect(describeRule(rule('a'))).toBe('everything');
        expect(describeRule(rule('a', { sourcePlugin: 'github', repositoryPattern: 'acme/deployer', roles: ['code_reviewer'], labels: ['infra'] }))).toBe('work from github, repository acme/deployer, role code_reviewer, labelled infra');
    });
});
