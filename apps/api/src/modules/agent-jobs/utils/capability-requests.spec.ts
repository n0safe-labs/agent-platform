import { describe, expect, it } from 'vitest';
import { actionGranted, continuationNote, describeCapability, effectiveFrom, judge, parseCapabilityRequests, parseKinds, stripCapabilityBlocks, type AutoContext } from './capability-requests';

const block = (requests: unknown[]) => `Waiting.\n\`\`\`agent-capability\n${JSON.stringify({ requests })}\n\`\`\``;
const context = (over: Partial<AutoContext> = {}): AutoContext => ({ autoKinds: new Set(['budget']), secrets: ['NPM_TOKEN'], tools: ['jira-mcp'], autonomous: false, ...over });

describe('capability requests', () => {
    it('parses each kind and clamps nothing silently: bad ones are reported', () => {
        const { requests, problems } = parseCapabilityRequests(
            block([
                { kind: 'web_host', hosts: ['PyPI.org'], reason: 'docs' },
                { kind: 'budget', steps: 40 },
                { kind: 'budget', steps: 9999 },
                { kind: 'web_host', hosts: ['http://x.com'] },
                { kind: 'secret', name: 'npm_token' },
                { kind: 'approval', action: 'drop the old table', risk: 'data loss' },
            ]),
        );
        expect(requests.map((r) => r.kind)).toEqual(['web_host', 'budget', 'approval']);
        expect(requests[0].payload.hosts).toEqual(['pypi.org']);
        expect(problems).toHaveLength(3);
    });

    it('keeps at most four requests, and strips the block from the answer', () => {
        const many = Array.from({ length: 6 }, () => ({ kind: 'budget', steps: 5 }));
        const parsed = parseCapabilityRequests(block(many));
        expect(parsed.requests).toHaveLength(4);
        expect(parsed.problems.join(' ')).toContain('only the first 4');
        expect(stripCapabilityBlocks(block(many))).toBe('Waiting.');
    });

    it('lets a rule approve only what is safe, and never a credential or an approval by default', () => {
        const ask = (kind: string, payload: Record<string, unknown>) => ({ kind, payload, reason: '' }) as never;
        expect(judge(ask('budget', { steps: 40 }), context()).decision).toBe('approve');
        expect(judge(ask('budget', { steps: 150 }), context()).decision).toBe('ask');
        expect(judge(ask('web_host', { hosts: ['pypi.org'] }), context()).decision).toBe('ask');
        expect(judge(ask('web_host', { hosts: ['pypi.org'] }), context({ autoKinds: new Set(['web_host']) })).decision).toBe('approve');
        expect(judge(ask('web_host', { hosts: ['db.internal'] }), context({ autoKinds: new Set(['web_host']) })).decision).toBe('deny');
        expect(judge(ask('secret', { name: 'OTHER' }), context()).decision).toBe('deny');
        expect(judge(ask('secret', { name: 'NPM_TOKEN' }), context()).decision).toBe('ask');
        expect(judge(ask('tool', { server: 'unknown' }), context()).decision).toBe('deny');
        expect(judge(ask('approval', { action: 'x' }), context({ autoKinds: new Set(['approval']) })).decision).toBe('ask');
    });

    it('refuses instead of asking when nobody is there to answer', () => {
        expect(judge({ kind: 'secret', payload: { name: 'NPM_TOKEN' }, reason: '' }, context({ autonomous: true })).decision).toBe('deny');
        expect(judge({ kind: 'approval', payload: { action: 'delete it' }, reason: '' }, context({ autonomous: true })).decision).toBe('deny');
    });

    it('never auto-approves secrets, tools or approvals even when configured', () => {
        expect([...parseKinds('web_host, budget, secret, approval, tool, nonsense')]).toEqual(['web_host', 'budget']);
    });

    it('adds grants up, skipping expired ones and capping totals', () => {
        const now = new Date('2026-01-10T00:00:00Z');
        const effective = effectiveFrom(
            [
                { kind: 'web_host', payload: { hosts: ['a.com', 'b.com'] }, expiresAt: null },
                { kind: 'web_host', payload: { hosts: ['old.com'] }, expiresAt: new Date('2026-01-01T00:00:00Z') },
                { kind: 'budget', payload: { steps: 30, minutes: 10 }, expiresAt: null },
                { kind: 'budget', payload: { steps: 500 }, expiresAt: null },
                { kind: 'resources', payload: { memoryMb: 99999, cpus: 2 }, expiresAt: null },
            ],
            now,
        );
        expect(effective.hosts).toEqual(['a.com', 'b.com']);
        expect(effective.steps).toBe(400);
        expect(effective.minutes).toBe(10);
        expect(effective.memoryMb).toBe(8192);
    });

    it('spells decisions out for the next run', () => {
        const note = continuationNote([
            { kind: 'web_host', payload: { hosts: ['pypi.org'] }, status: 'approved' },
            { kind: 'secret', payload: { name: 'NPM_TOKEN' }, status: 'denied', note: 'use the public registry' },
        ]);
        expect(note).toContain('read pypi.org: GRANTED');
        expect(note).toContain('NPM_TOKEN: REFUSED (use the public registry)');
        expect(note).toContain('Do not ask again');
    });
});

describe('action requests', () => {
    it('parses an action with its tool and target, and rejects a malformed tool name', () => {
        const { requests, problems } = parseCapabilityRequests(
            block([
                { kind: 'action', tool: 'ticket_create', target: 'github:acme/app', reason: 'file the follow-up' },
                { kind: 'action', tool: 'knowledge_write', target: 'global' },
                { kind: 'action', tool: 'Bad Tool' },
                { kind: 'action' },
            ]),
        );
        expect(requests).toEqual([
            { kind: 'action', payload: { tool: 'ticket_create', target: 'github:acme/app' }, reason: 'file the follow-up' },
            { kind: 'action', payload: { tool: 'knowledge_write', target: 'global' }, reason: '' },
        ]);
        expect(problems).toHaveLength(2);
        expect(describeCapability('action', requests[0].payload)).toBe('permission to use ticket_create on github:acme/app');
    });

    it('is never approved by a rule, even when listed, and is refused when nobody can answer', () => {
        const ask = { kind: 'action', payload: { tool: 'ticket_create' }, reason: '' } as never;
        expect(judge(ask, context({ autoKinds: new Set(['action']) })).decision).toBe('ask');
        expect(judge(ask, context({ autonomous: true })).decision).toBe('deny');
        expect([...parseKinds('budget, action')]).toEqual(['budget']);
    });

    it('collects approved actions and matches tool plus target', () => {
        const effective = effectiveFrom([
            { kind: 'action', payload: { tool: 'ticket_create', target: 'GitHub:Acme/App' }, expiresAt: null },
            { kind: 'action', payload: { tool: 'knowledge_write', target: '*' }, expiresAt: null },
            { kind: 'action', payload: { tool: 'ticket_comment' }, expiresAt: null },
            { kind: 'action', payload: { tool: 'ticket_create', target: 'old' }, expiresAt: new Date('2020-01-01') },
        ]);
        expect(effective.actions).toEqual([
            { tool: 'ticket_create', target: 'github:acme/app' },
            { tool: 'knowledge_write', target: '*' },
            { tool: 'ticket_comment', target: '*' },
        ]);
        expect(actionGranted(effective.actions, 'ticket_create', 'github:acme/app')).toBe(true);
        expect(actionGranted(effective.actions, 'ticket_create', 'github:acme/other')).toBe(false);
        expect(actionGranted(effective.actions, 'knowledge_write', 'global')).toBe(true);
        expect(actionGranted(effective.actions, 'ticket_comment', 'jira:PROJ-1')).toBe(true);
        expect(actionGranted(effective.actions, 'ticket_update', 'x')).toBe(false);
        expect(actionGranted([], 'ticket_create', 'x')).toBe(false);
    });
});
