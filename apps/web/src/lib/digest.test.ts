import { describe, expect, it } from 'vitest';
import { buildDigest, digestToMarkdown, type DigestCosts, type DigestDecision, type DigestJob } from './digest';

const NOW = '2026-11-14T12:00:00.000Z';

const job = (input: Partial<DigestJob> & Pick<DigestJob, 'id' | 'state' | 'createdAt'>): DigestJob => ({
    repositoryFullName: 'acme/api',
    ...input,
});

const decision = (input: Partial<DigestDecision> & Pick<DigestDecision, 'type' | 'createdAt'>): DigestDecision => ({
    title: `${input.type} request`,
    pending: true,
    risk: { level: 'low' },
    ...input,
});

const costs: DigestCosts = {
    period: 'week',
    since: '2026-11-08T00:00:00.000Z',
    currency: 'USD',
    totals: { costUsd: 12.5, inputTokens: 1000, outputTokens: 200, jobs: 4, pricedJobs: 3, unpricedJobs: 1 },
    byProject: [
        { scope: 'repo:acme/api', costUsd: 9.5, jobs: 3, monthCostUsd: 20, budget: 50, percent: 40, state: 'ok' },
        { scope: 'repo:acme/web', costUsd: 3, jobs: 1, monthCostUsd: 3, budget: null, percent: null, state: 'ok' },
    ],
};

describe('buildDigest', () => {
    it('counts only jobs inside the day window and buckets every state', () => {
        const digest = buildDigest({
            period: 'day',
            now: NOW,
            jobs: [
                job({ id: '1', state: 'SUCCEEDED', createdAt: '2026-11-14T08:00:00.000Z' }),
                job({ id: '2', state: 'FAILED', createdAt: '2026-11-14T09:00:00.000Z', failureKind: 'agent_failure' }),
                job({ id: '3', state: 'CANCELLED', createdAt: '2026-11-14T10:00:00.000Z' }),
                job({ id: '4', state: 'RUNNING', createdAt: '2026-11-14T11:00:00.000Z' }),
                job({ id: '5', state: 'WAITING_FOR_INPUT', createdAt: '2026-11-14T11:30:00.000Z' }),
                job({ id: '6', state: 'QUEUED', createdAt: '2026-11-14T11:45:00.000Z' }),
                job({ id: 'old', state: 'SUCCEEDED', createdAt: '2026-11-12T12:00:00.000Z' }),
            ],
        });
        expect(digest.activity).toEqual({ total: 6, succeeded: 1, failed: 1, cancelled: 1, running: 1, waiting: 1, queued: 1 });
        expect(digest.since).toBe('2026-11-13T12:00:00.000Z');
        expect(digest.until).toBe(NOW);
    });

    it('includes a two-day-old job in the week window', () => {
        const digest = buildDigest({
            period: 'week',
            now: NOW,
            jobs: [job({ id: 'old', state: 'SUCCEEDED', createdAt: '2026-11-12T12:00:00.000Z' })],
        });
        expect(digest.activity.total).toBe(1);
        expect(digest.since).toBe('2026-11-07T12:00:00.000Z');
    });

    it('groups activity by project, largest first', () => {
        const digest = buildDigest({
            period: 'day',
            now: NOW,
            jobs: [
                job({ id: 'a', state: 'SUCCEEDED', createdAt: '2026-11-14T08:00:00.000Z', repositoryFullName: 'acme/web' }),
                job({ id: 'b', state: 'FAILED', createdAt: '2026-11-14T09:00:00.000Z', repositoryFullName: 'acme/api' }),
                job({ id: 'c', state: 'RUNNING', createdAt: '2026-11-14T10:00:00.000Z', repositoryFullName: 'acme/api' }),
            ],
        });
        expect(digest.projects).toEqual([
            { project: 'acme/api', total: 2, succeeded: 0, failed: 1, running: 1 },
            { project: 'acme/web', total: 1, succeeded: 1, failed: 0, running: 0 },
        ]);
    });

    it('groups failures by kind and keeps up to three examples', () => {
        const digest = buildDigest({
            period: 'day',
            now: NOW,
            jobs: [
                job({ id: '1', state: 'FAILED', createdAt: '2026-11-14T08:00:00.000Z', failureKind: 'agent_failure', sourceRef: 'PROJ-1' }),
                job({ id: '2', state: 'FAILED', createdAt: '2026-11-14T09:00:00.000Z', failureKind: 'agent_failure', sourceRef: 'PROJ-2' }),
                job({ id: '3', state: 'TIMED_OUT', createdAt: '2026-11-14T10:00:00.000Z', failureKind: 'timeout', sourceRef: 'PROJ-3' }),
                job({ id: '4', state: 'FAILED', createdAt: '2026-11-14T11:00:00.000Z' }),
            ],
        });
        expect(digest.failures).toEqual([
            { kind: 'agent_failure', count: 2, examples: ['PROJ-1', 'PROJ-2'] },
            { kind: 'timeout', count: 1, examples: ['PROJ-3'] },
            { kind: 'unknown', count: 1, examples: ['4'] },
        ]);
    });

    it('counts pending decisions, high risk and the oldest one', () => {
        const digest = buildDigest({
            period: 'day',
            now: NOW,
            decisions: [
                decision({ type: 'capability', createdAt: '2026-11-14T08:00:00.000Z', risk: { level: 'high' } }),
                decision({ type: 'capability', createdAt: '2026-11-13T20:00:00.000Z' }),
                decision({ type: 'repository', createdAt: '2026-11-14T10:00:00.000Z', risk: { level: 'critical' } }),
                decision({ type: 'person', createdAt: '2026-11-14T11:00:00.000Z', pending: false }),
            ],
        });
        expect(digest.decisions.pending).toBe(3);
        expect(digest.decisions.highRisk).toBe(2);
        expect(digest.decisions.oldestAt).toBe('2026-11-13T20:00:00.000Z');
        expect(digest.decisions.byType).toEqual([
            { type: 'capability', label: 'Agent request', count: 2 },
            { type: 'repository', label: 'Repository access', count: 1 },
        ]);
    });

    it('passes cost through, sorted by spend, and flags a capped job page', () => {
        const digest = buildDigest({ period: 'week', now: NOW, jobs: [job({ id: '1', state: 'SUCCEEDED', createdAt: '2026-11-14T10:00:00.000Z' })], costs, jobLimit: 1 });
        expect(digest.cost?.topProjects.map((row) => row.scope)).toEqual(['repo:acme/api', 'repo:acme/web']);
        expect(digest.cost?.totals.costUsd).toBe(12.5);
        expect(digest.sourceTruncated).toBe(true);
    });

    it('stays honest when there is no data', () => {
        const digest = buildDigest({ period: 'day', now: NOW });
        expect(digest.activity.total).toBe(0);
        expect(digest.projects).toEqual([]);
        expect(digest.failures).toEqual([]);
        expect(digest.cost).toBeNull();
        expect(digest.decisions).toMatchObject({ pending: 0, highRisk: 0, oldestAt: null, byType: [] });
        expect(digest.sourceTruncated).toBe(false);
    });
});

describe('digestToMarkdown', () => {
    it('renders activity, failures, cost and pending decisions', () => {
        const digest = buildDigest({
            period: 'day',
            now: NOW,
            jobs: [
                job({ id: '1', state: 'SUCCEEDED', createdAt: '2026-11-14T08:00:00.000Z' }),
                job({ id: '2', state: 'FAILED', createdAt: '2026-11-14T09:00:00.000Z', failureKind: 'agent_failure', sourceRef: 'PROJ-2' }),
            ],
            costs,
            decisions: [decision({ type: 'capability', createdAt: '2026-11-14T10:00:00.000Z', risk: { level: 'critical' } })],
        });
        const markdown = digestToMarkdown(digest);
        expect(markdown).toContain('# Daily digest · 2026-11-14');
        expect(markdown).toContain('2 jobs: 1 succeeded, 1 failed');
        expect(markdown).toContain('| acme/api | 2 | 1 | 1 | 0 |');
        expect(markdown).toContain('- agent_failure: 1 (PROJ-2)');
        expect(markdown).toContain('USD 12.50 across 4 jobs');
        expect(markdown).toContain('- 1 pending: 1 agent request.');
        expect(markdown).toContain('- 1 high or critical risk.');
        expect(markdown).toContain('No notifications are sent');
    });

    it('says what is empty instead of inventing activity', () => {
        const markdown = digestToMarkdown(buildDigest({ period: 'week', now: NOW }));
        expect(markdown).toContain('# Weekly digest · 2026-11-14');
        expect(markdown).toContain('No job started in this window.');
        expect(markdown).toContain('No failure in this window.');
        expect(markdown).toContain('Cost data unavailable.');
        expect(markdown).toContain('Nothing pending.');
    });
});
