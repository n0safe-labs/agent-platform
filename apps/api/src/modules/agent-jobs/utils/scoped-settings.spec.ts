import { describe, expect, it } from 'vitest';
import { applyOverrides, autonomyOf, cleanOverrides, resolveSettings, scopeApplies, subjectOf, type ScopedSetting } from './scoped-settings';

const rule = (over: Partial<ScopedSetting> & Pick<ScopedSetting, 'dimension' | 'pattern'>): ScopedSetting => ({ id: over.id ?? `${over.dimension}-${over.pattern}`, name: '', enabled: true, position: 0, sourcePlugin: null, overrides: {}, ...over });
const subject = subjectOf({
    sourcePlugin: 'jira',
    codePlugin: 'github',
    project: 'PORTAL',
    repository: 'acme/portal',
    context: { board: ['Portal board'], epic: ['PORTAL-12'], sprint: ['Sprint 14'], component: ['Checkout', 'Cart'], 'issue-type': ['Bug'], label: ['backend'] },
});

describe('scopeApplies', () => {
    it('matches each dimension against the values the work has for it', () => {
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'PORTAL' }), subject)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'ADMIN' }), subject)).toBe(false);
        expect(scopeApplies(rule({ dimension: 'repository', pattern: 'ACME/PORTAL' }), subject)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'board', pattern: 'Portal*' }), subject)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'epic', pattern: 'PORTAL-12' }), subject)).toBe(true);
    });

    it('never matches a board or an epic the work does not have', () => {
        expect(scopeApplies(rule({ dimension: 'epic', pattern: '*' }), { ...subject, values: { ...subject.values, epic: [] } })).toBe(false);
        expect(scopeApplies(rule({ dimension: 'board', pattern: '*' }), { ...subject, values: { ...subject.values, board: [] } })).toBe(false);
    });

    it('respects the platform filter and the enabled switch', () => {
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'PORTAL', sourcePlugin: 'github' }), subject)).toBe(false);
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'PORTAL', enabled: false }), subject)).toBe(false);
    });
});

describe('resolveSettings', () => {
    it('lets the most specific dimension win a single value', () => {
        const { overrides, applied } = resolveSettings(
            [rule({ dimension: 'epic', pattern: 'PORTAL-12', overrides: { autonomy: 'autonomous' } }), rule({ dimension: 'project', pattern: 'PORTAL', overrides: { autonomy: 'interactive', createIssues: true } })],
            subject,
        );
        expect(overrides.autonomy).toBe('autonomous');
        expect(overrides.createIssues).toBe(true);
        expect(applied.map((entry) => entry.dimension)).toEqual(['project', 'epic']);
    });

    it('lets a later position win within a dimension', () => {
        const { overrides } = resolveSettings([rule({ dimension: 'project', pattern: '*', position: 2, overrides: { maxSubAgents: 5 } }), rule({ dimension: 'project', pattern: 'PORTAL', position: 1, overrides: { maxSubAgents: 1 } })], subject);
        expect(overrides.maxSubAgents).toBe(5);
    });

    it('keeps the instructions of every scope, general first, and unions path rules', () => {
        const { overrides } = resolveSettings(
            [
                rule({ dimension: 'epic', pattern: 'PORTAL-12', name: 'Checkout epic', overrides: { instructions: 'Use the new payment API.', blockedPaths: ['billing/**'] } }),
                rule({ dimension: 'project', pattern: 'PORTAL', overrides: { instructions: 'Follow the portal style guide.', blockedPaths: ['infra/**', 'billing/**'] } }),
            ],
            subject,
        );
        expect(overrides.instructions?.indexOf('style guide')).toBeLessThan(overrides.instructions?.indexOf('payment API') ?? -1);
        expect(overrides.instructions).toContain('## Checkout epic (epic)');
        expect(overrides.blockedPaths).toEqual(['infra/**', 'billing/**']);
    });

    it('lets the most specific scope set the step budget', () => {
        const { overrides } = resolveSettings([rule({ dimension: 'epic', pattern: 'PORTAL-12', overrides: { maxSteps: 200 } }), rule({ dimension: 'project', pattern: 'PORTAL', overrides: { maxSteps: 40 } })], subject);
        expect(overrides.maxSteps).toBe(200);
        expect(applyOverrides({ maxSteps: 60 }, overrides)).toEqual({ maxSteps: 200 });
    });

    it('lets an epic restrict the toolbox of a project', () => {
        const { overrides } = resolveSettings([rule({ dimension: 'epic', pattern: 'PORTAL-12', overrides: { toolPreset: 'read-only' } }), rule({ dimension: 'project', pattern: 'PORTAL', overrides: { toolPreset: 'full' } })], subject);
        expect(overrides.toolPreset).toBe('read-only');
        expect(applyOverrides({ toolPreset: 'full' }, overrides)).toEqual({ toolPreset: 'read-only' });
    });

    it('returns nothing when no scope applies', () => {
        expect(resolveSettings([rule({ dimension: 'project', pattern: 'OTHER', overrides: { autonomy: 'autonomous' } })], subject)).toEqual({ overrides: {}, applied: [] });
    });
});

describe('platform dimensions', () => {
    it('knows the dimensions of Jira work: project, board, epic, sprint, component, issue type, label', () => {
        for (const [dimension, pattern] of [['project', 'PORTAL'], ['board', 'Portal board'], ['epic', 'PORTAL-12'], ['sprint', 'Sprint *'], ['component', 'Checkout'], ['issue-type', 'Bug'], ['label', 'back*']] as const) {
            expect(scopeApplies(rule({ dimension, pattern, sourcePlugin: 'jira' }), subject), dimension).toBe(true);
        }
        // One of several values is enough.
        expect(scopeApplies(rule({ dimension: 'component', pattern: 'Cart' }), subject)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'component', pattern: 'Search' }), subject)).toBe(false);
    });

    it('knows the dimensions of GitHub work: organization, repository, Projects board, milestone', () => {
        const github = subjectOf({ sourcePlugin: 'github', project: 'acme/portal', repository: 'acme/portal', context: { organization: ['acme'], board: ['Roadmap'], milestone: ['v2.0'] } });
        expect(scopeApplies(rule({ dimension: 'organization', pattern: 'ACME', sourcePlugin: 'github' }), github)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'acme/*', sourcePlugin: 'github' }), github)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'board', pattern: 'Roadmap' }), github)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'milestone', pattern: 'v2.*' }), github)).toBe(true);
        // A Jira setting never applies to GitHub work, and GitHub has no epic to match.
        expect(scopeApplies(rule({ dimension: 'epic', pattern: '*', sourcePlugin: 'jira' }), github)).toBe(false);
        expect(scopeApplies(rule({ dimension: 'epic', pattern: '*' }), github)).toBe(false);
    });

    it('a repository setting follows the code platform, not the platform tracking the work', () => {
        expect(scopeApplies(rule({ dimension: 'repository', pattern: 'acme/portal', sourcePlugin: 'github' }), subject)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'repository', pattern: 'acme/portal', sourcePlugin: 'jira' }), subject)).toBe(false);
        expect(scopeApplies(rule({ dimension: 'repository', pattern: 'acme/portal', sourcePlugin: 'gitlab' }), subject)).toBe(false);
    });

    it('the work scope is always the project dimension, whatever the platform reports', () => {
        const bare = subjectOf({ sourcePlugin: 'gitlab', project: 'acme/group/app', repository: 'acme/group/app' });
        expect(bare.values.project).toEqual(['acme/group/app']);
        // * stays inside one path segment: acme/* does not reach into a subgroup, acme/group/* does.
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'acme/*' }), bare)).toBe(false);
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'acme/group/*' }), bare)).toBe(true);
        expect(scopeApplies(rule({ dimension: 'project', pattern: 'acme/group/app' }), bare)).toBe(true);
    });

    it('orders dimensions broad to specific by the platform\'s own ranks, and by the shared ones when it gives none', () => {
        const rules = [
            rule({ dimension: 'epic', pattern: '*', overrides: { maxSteps: 200 } }),
            rule({ dimension: 'sprint', pattern: '*', overrides: { maxSteps: 120 } }),
            rule({ dimension: 'project', pattern: 'PORTAL', overrides: { maxSteps: 40 } }),
        ];
        // Shared ranks: the epic (50) is broader than the sprint (55), so the sprint is the more specific one.
        expect(resolveSettings(rules, subject).applied.map((entry) => entry.dimension)).toEqual(['project', 'epic', 'sprint']);
        expect(resolveSettings(rules, subject).overrides.maxSteps).toBe(120);
        // A platform that ranks the sprint as broader than the epic changes who wins.
        const custom = resolveSettings(rules, subject, { project: 1, sprint: 2, epic: 3 });
        expect(custom.applied.map((entry) => entry.dimension)).toEqual(['project', 'sprint', 'epic']);
        expect(custom.overrides.maxSteps).toBe(200);
    });

    it('a rule with no platform (an older one) still applies to any platform\'s work', () => {
        expect(scopeApplies(rule({ dimension: 'label', pattern: 'backend', sourcePlugin: null }), subject)).toBe(true);
    });
});

describe('cleanOverrides', () => {
    it('keeps only known keys with the right types', () => {
        expect(cleanOverrides({ autonomy: 'wild', instructions: '  hi  ', maxSubAgents: 999, publishDraftPr: 'yes', allowedPaths: ['src/**', 3, ''], junk: 1 })).toEqual({ instructions: 'hi', maxSubAgents: 50, allowedPaths: ['src/**'] });
        expect(cleanOverrides({ toolPreset: 'read-only' })).toEqual({ toolPreset: 'read-only' });
        expect(cleanOverrides({ toolPreset: 'everything' })).toEqual({});
        expect(cleanOverrides({ maxSteps: 2 })).toEqual({ maxSteps: 5 });
        expect(cleanOverrides({ maxSteps: 9999 })).toEqual({ maxSteps: 500 });
        expect(cleanOverrides(null)).toEqual({});
    });
});

describe('applyOverrides', () => {
    it('layers overrides over a configuration without touching the original', () => {
        const base = { autonomy: 'interactive', instructions: 'Base.', publishDraftPr: true, blockedPaths: ['a'] as string[] };
        const next = applyOverrides(base, { autonomy: 'autonomous', instructions: 'More.', publishDraftPr: false, blockedPaths: ['b'] });
        expect(next).toEqual({ autonomy: 'autonomous', instructions: 'Base.\n\nMore.', publishDraftPr: false, blockedPaths: ['a', 'b'] });
        expect(base.autonomy).toBe('interactive');
    });

    it('returns the configuration itself when there is nothing to apply, and null for none', () => {
        const base = { instructions: 'x' };
        expect(applyOverrides(base, {})).toBe(base);
        expect(applyOverrides(null, { autonomy: 'autonomous' })).toBeNull();
    });
});

describe('autonomyOf', () => {
    it('defaults to interactive for anything that is not a known mode', () => {
        expect(autonomyOf({ autonomy: 'autonomous' })).toBe('autonomous');
        expect(autonomyOf({ autonomy: 'weird' })).toBe('interactive');
        expect(autonomyOf(null)).toBe('interactive');
    });
});
