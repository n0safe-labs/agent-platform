import { describe, expect, it } from 'vitest';
import {
    assessRisk,
    buildQueue,
    bulkGuard,
    filterQueue,
    mentionsDestructive,
    mentionsProduction,
    sortQueue,
} from './queue';
import type { CapabilityRequestLike, EnvironmentRequestLike, PersonRequestLike, RepositoryRequestLike } from './queue';

const NOW = Date.parse('2026-01-10T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const repository = (overrides: Partial<RepositoryRequestLike> = {}): RepositoryRequestLike => ({
    id: 'r1',
    jobId: 'j1',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    codePlugin: 'github',
    repository: 'acme/lib',
    access: 'read',
    reason: 'Needs the shared types',
    status: 'pending',
    remember: false,
    decidedBy: null,
    decidedAt: null,
    createdAt: ago(2 * 60 * 60 * 1000),
    ...overrides,
});

const capability = (overrides: Partial<CapabilityRequestLike> = {}): CapabilityRequestLike => ({
    id: 'c1',
    jobId: 'j1',
    jobTitle: 'Fix login',
    scope: 'github:acme/app',
    kind: 'web_host',
    payload: { hosts: ['pypi.org'] },
    reason: 'Install a dependency',
    status: 'pending',
    decidedBy: null,
    duration: null,
    note: '',
    createdAt: ago(30 * 60 * 1000),
    decidedAt: null,
    ...overrides,
});

const person = (overrides: Partial<PersonRequestLike> = {}): PersonRequestLike => ({
    id: 'p1',
    platform: 'github',
    githubId: 7,
    login: 'mallory',
    name: null,
    avatarUrl: null,
    attempts: 3,
    lastRequestedAt: ago(5 * 60 * 1000),
    ...overrides,
});

const environment = (overrides: Partial<EnvironmentRequestLike> = {}): EnvironmentRequestLike => ({
    id: 'e1',
    scope: 'github:acme/app',
    jobId: 'j1',
    need: 'A preview environment to try the login fix',
    reason: 'Staging has no SSO button',
    status: 'open',
    resolvedBy: null,
    createdAt: ago(4 * 60 * 60 * 1000),
    ...overrides,
});

describe('risk scoring', () => {
    it('is low when nothing signals risk', () => {
        const risk = assessRisk({ destructive: false, production: false, credential: false, writeAccess: false, budget: false, unknownActor: false });
        expect(risk.level).toBe('low');
        expect(risk.score).toBe(0);
        expect(risk.reasons).toEqual([]);
    });

    it('rates write access as medium and explains why', () => {
        const risk = assessRisk({ destructive: false, production: false, credential: false, writeAccess: true, budget: false, unknownActor: false });
        expect(risk.level).toBe('medium');
        expect(risk.reasons).toContain('Grants write access');
    });

    it('rates production as high even without writes', () => {
        const risk = assessRisk({ destructive: false, production: true, credential: false, writeAccess: false, budget: false, unknownActor: false });
        expect(risk.level).toBe('high');
        expect(risk.reasons).toEqual(['Points at production']);
    });

    it('rates a destructive production action as critical with every reason', () => {
        const risk = assessRisk({ destructive: true, production: true, credential: false, writeAccess: true, budget: false, unknownActor: false });
        expect(risk.level).toBe('critical');
        expect(risk.reasons).toHaveLength(3);
        expect(risk.score).toBe(110);
    });

    it('flags budget, credentials and unknown people', () => {
        expect(assessRisk({ destructive: false, production: false, credential: false, writeAccess: false, budget: true, unknownActor: false }).level).toBe('low');
        expect(assessRisk({ destructive: false, production: false, credential: true, writeAccess: false, budget: false, unknownActor: false }).level).toBe('high');
        expect(assessRisk({ destructive: false, production: false, credential: false, writeAccess: false, budget: false, unknownActor: true }).level).toBe('medium');
    });

    it('spots destructive and production wording', () => {
        expect(mentionsDestructive('force-push the branch')).toBe(true);
        expect(mentionsDestructive('read the changelog')).toBe(false);
        expect(mentionsProduction('deploy to production')).toBe(true);
        expect(mentionsProduction('preview environment')).toBe(false);
    });
});

describe('buildQueue', () => {
    it('merges the four sources with type, requester, project and risk', () => {
        const items = buildQueue({ repositories: [repository({ access: 'write' })], capabilities: [capability()], people: [person()], environments: [environment()] });
        expect(items).toHaveLength(4);
        const byType = Object.fromEntries(items.map((item) => [item.type, item]));
        expect(byType.repository?.title).toBe('Write access to acme/lib');
        expect(byType.repository?.project).toBe('github:acme/app');
        expect(byType.repository?.risk.level).toBe('medium');
        expect(byType.capability?.title).toBe('Wants to read pypi.org');
        expect(byType.person?.requester).toBe('mallory');
        expect(byType.person?.risk.level).toBe('medium');
        expect(byType.environment?.detail).toBe('github:acme/app');
    });

    it('scores a destructive action aimed at production as critical', () => {
        const items = buildQueue({
            capabilities: [capability({ kind: 'action', payload: { tool: 'repo_delete', target: 'github:acme/production' }, reason: 'Clean up' })],
        });
        expect(items[0]?.risk.level).toBe('critical');
        expect(items[0]?.risk.reasons).toContain('Touches something destructive (delete, reset, overwrite…)');
        expect(items[0]?.risk.reasons).toContain('Points at production');
    });

    it('marks a credential as blocked when the operator never made it requestable', () => {
        const items = buildQueue({ capabilities: [capability({ kind: 'secret', payload: { name: 'NPM_TOKEN' } })], catalog: { secrets: [], tools: [] } });
        expect(items[0]?.blocked).toContain('AGENT_REQUESTABLE_SECRETS');
        const allowed = buildQueue({ capabilities: [capability({ kind: 'secret', payload: { name: 'NPM_TOKEN' } })], catalog: { secrets: ['NPM_TOKEN'], tools: [] } });
        expect(allowed[0]?.blocked).toBeNull();
    });

    it('puts the expiry of a matching grant on an approved capability', () => {
        const expiresAt = '2026-01-17T12:00:00.000Z';
        const items = buildQueue({
            capabilities: [capability({ status: 'approved', duration: 'week' })],
            grants: [{ kind: 'web_host', jobId: 'j1', scope: 'github:acme/app', expiresAt }],
        });
        expect(items[0]?.expiresAt).toBe(expiresAt);
        expect(items[0]?.requested).toBe('For a week');
    });
});

describe('sort and filters', () => {
    const items = buildQueue({
        repositories: [
            repository({ id: 'r1', createdAt: ago(8 * 24 * 60 * 60 * 1000) }),
            repository({ id: 'r2', access: 'write', repository: 'acme/prod-config', createdAt: ago(60 * 60 * 1000) }),
        ],
        capabilities: [capability({ status: 'approved', decidedAt: ago(60 * 1000) })],
        people: [person()],
        environments: [environment({ scope: 'global' })],
    });

    it('puts pending before decided, then risk, then age', () => {
        const sorted = sortQueue(items);
        expect(sorted[0]?.risk.level).toBe('high');
        expect(sorted.at(-1)?.status).toBe('approved');
        expect(sorted.findIndex((item) => item.pending)).toBeLessThan(sorted.findIndex((item) => !item.pending));
    });

    it('filters by type, project, risk, status and age', () => {
        expect(filterQueue(items, { type: 'person', project: 'all', risk: 'all', status: 'pending', age: 'any' })).toHaveLength(1);
        expect(filterQueue(items, { type: 'all', project: 'global', risk: 'all', status: 'pending', age: 'any' }).map((item) => item.type)).toEqual(['environment']);
        expect(filterQueue(items, { type: 'all', project: 'all', risk: 'medium', status: 'pending', age: 'any' }).length).toBeGreaterThan(0);
        expect(filterQueue(items, { type: 'all', project: 'all', risk: 'all', status: 'decided', age: 'any' }).map((item) => item.status)).toEqual(['approved']);
        expect(filterQueue(items, { type: 'all', project: 'all', risk: 'all', status: 'all', age: 'older' }, NOW).map((item) => item.id)).toEqual(['r1']);
    });

    it('treats age buckets as minimum windows', () => {
        expect(filterQueue(items, { type: 'all', project: 'all', risk: 'all', status: 'all', age: 'hour' }, NOW)).toHaveLength(2);
        expect(filterQueue(items, { type: 'all', project: 'all', risk: 'all', status: 'all', age: 'day' }, NOW)).toHaveLength(4);
        expect(filterQueue(items, { type: 'all', project: 'all', risk: 'all', status: 'all', age: 'week' }, NOW)).toHaveLength(4);
    });
});

describe('bulk safety', () => {
    const repos = buildQueue({ repositories: [repository({ id: 'r1' }), repository({ id: 'r2' })] });

    it('allows safe same-type bulk approval without a confirmation', () => {
        expect(bulkGuard(repos)).toEqual({ allowed: true, needsConfirmation: false, blocked: null });
    });

    it('refuses mixed types and already-decided requests', () => {
        const mixed = buildQueue({ repositories: [repository()], people: [person()] });
        expect(bulkGuard(mixed).allowed).toBe(false);
        expect(bulkGuard([...repos, ...buildQueue({ capabilities: [capability({ status: 'denied' })] })]).allowed).toBe(false);
    });

    it('requires a confirmation for production, destructive or people access', () => {
        const production = buildQueue({ capabilities: [capability({ id: 'c1', kind: 'action', payload: { tool: 'deploy', target: 'production' } }), capability({ id: 'c2', kind: 'action', payload: { tool: 'deploy', target: 'production' } })] });
        expect(bulkGuard(production).needsConfirmation).toBe(true);
        expect(bulkGuard(buildQueue({ people: [person()] })).needsConfirmation).toBe(true);
    });

    it('refuses a selection with a blocked request', () => {
        const blocked = buildQueue({ capabilities: [capability({ kind: 'secret', payload: { name: 'NPM_TOKEN' } })], catalog: { secrets: [], tools: [] } });
        expect(bulkGuard(blocked).allowed).toBe(false);
        expect(bulkGuard(blocked).blocked).toContain('requestable');
    });
});
