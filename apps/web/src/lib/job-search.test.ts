import { describe, expect, it } from 'vitest';
import { anchorForEvent, groupSessionHits, hitNav, sessionSearchUrl, type SessionSearchHit } from './job-search';
import type { TranscriptItem } from './session';

const hit = (overrides: Partial<SessionSearchHit> = {}): SessionSearchHit => ({
    jobId: 'job-1',
    jobTitle: 'Checkout crashes',
    sourceRef: 'acme/shop#7',
    repositoryFullName: 'acme/shop',
    state: 'FAILED',
    role: 'issue_solver',
    eventId: 'e1',
    seq: 1,
    type: 'agent.turn.delta',
    level: 'info',
    kind: 'message',
    message: 'The checkout form throws',
    snippet: 'The checkout form throws',
    at: '2026-01-01T00:00:01.000Z',
    toolCallId: null,
    ...overrides,
});

describe('session search grouping', () => {
    it('groups by job in arrival order and keeps the real count per job', () => {
        const groups = groupSessionHits([hit({ eventId: 'a' }), hit({ eventId: 'b', jobId: 'job-2', jobTitle: 'Review' }), hit({ eventId: 'c' }), hit({ eventId: 'd' })], 2);
        expect(groups.map((group) => group.jobId)).toEqual(['job-1', 'job-2']);
        expect(groups[0]).toMatchObject({ total: 3, jobTitle: 'Checkout crashes' });
        expect(groups[0]?.matches.map((entry) => entry.eventId)).toEqual(['a', 'c']);
        expect(groups[1]?.total).toBe(1);
    });

    it('returns no groups for no hits', () => {
        expect(groupSessionHits([])).toEqual([]);
    });

    it('builds a bounded search URL and omits empty filters', () => {
        expect(sessionSearchUrl('http://api', { query: 'checkout', state: 'FAILED', limit: 20 })).toBe('http://api/agent-jobs/search?query=checkout&state=FAILED&limit=20');
        expect(sessionSearchUrl('http://api', { query: 'x y' })).toBe('http://api/agent-jobs/search?query=x+y');
    });
});

describe('search hit to transcript anchor', () => {
    const items = [
        { kind: 'text', key: 'm-e1', at: '2026-01-01T00:00:01.000Z', text: 'hi' },
        { kind: 'tool', key: 't-c1', at: '2026-01-01T00:00:05.000Z', tool: { kind: 'tool', id: 'c1', name: 'run_command', status: 'done', startedAt: '2026-01-01T00:00:05.000Z' } },
        { kind: 'notice', key: 'n-e9', at: '2026-01-01T00:00:09.000Z', event: {}, type: 'job.validating', title: 'Validating', tone: 'info', message: null },
    ] as unknown as TranscriptItem[];

    it('addresses a tool by call id and a message by its event', () => {
        expect(anchorForEvent(items, { eventId: 'x', toolCallId: 'c1' })).toBe('tool-c1');
        expect(anchorForEvent(items, { eventId: 'e1' })).toBe('item-m-e1');
        expect(anchorForEvent(items, { eventId: 'e9' })).toBe('item-n-e9');
    });

    it('falls back to the nearest row when the exact event was folded', () => {
        expect(anchorForEvent(items, { eventId: 'gone', at: '2026-01-01T00:00:06.000Z' })).toBe('tool-c1');
        expect(anchorForEvent([], { eventId: 'gone' })).toBeNull();
    });

    it('keeps the jump parameters the job page needs', () => {
        expect(hitNav(hit({ toolCallId: 'c1' }))).toEqual({ event: 'e1', at: '2026-01-01T00:00:01.000Z', tool: 'c1' });
    });
});
