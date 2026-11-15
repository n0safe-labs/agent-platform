import { describe, expect, it } from 'vitest';
import type { AuditFinding } from '@/lib/safety-console';
import { blockedEvents, blockedRepositories, isBlockedFinding } from './blocked-filter';

const finding = (overrides: Partial<AuditFinding>): AuditFinding => ({
    eventId: 'e',
    jobId: 'j',
    jobTitle: 'Fix checkout',
    repositoryFullName: 'acme/api',
    jobState: 'FAILED',
    type: 'agent.tool.started',
    level: 'info',
    message: 'read src/checkout.ts',
    categories: [],
    at: '2026-11-15T10:00:00.000Z',
    ...overrides,
});

const findings: AuditFinding[] = [
    finding({ eventId: '1', message: 'Tool call blocked by policy', categories: ['policy'], at: '2026-11-15T09:00:00.000Z' }),
    finding({ eventId: '2', message: 'Access denied to repository', categories: ['denied', 'access'], repositoryFullName: 'acme/web', at: '2026-11-15T11:00:00.000Z' }),
    finding({ eventId: '3', message: 'exit code 1', categories: ['error'], at: '2026-11-15T12:00:00.000Z' }),
    finding({ eventId: '4', type: 'agent.request.refused', message: 'nothing to see', categories: [] }),
];

describe('blocked detection', () => {
    it('uses the denial category, the message and the event type', () => {
        expect(isBlockedFinding(findings[0]!)).toBe(true);
        expect(isBlockedFinding(findings[1]!)).toBe(true);
        expect(isBlockedFinding(findings[2]!)).toBe(false);
        expect(isBlockedFinding(findings[3]!)).toBe(true);
    });
});

describe('blocked list', () => {
    it('keeps only blocked events, newest first', () => {
        expect(blockedEvents(findings).map((row) => row.eventId)).toEqual(['2', '4', '1']);
    });

    it('filters by repository', () => {
        expect(blockedEvents(findings, { repository: 'acme/web' }).map((row) => row.eventId)).toEqual(['2']);
        expect(blockedEvents(findings, { repository: 'acme/api' }).map((row) => row.eventId)).toEqual(['4', '1']);
    });

    it('searches the reason, the type and the job title', () => {
        expect(blockedEvents(findings, { query: 'POLICY' }).map((row) => row.eventId)).toEqual(['1']);
        expect(blockedEvents(findings, { query: 'request.refused' }).map((row) => row.eventId)).toEqual(['4']);
        expect(blockedEvents(findings, { query: 'checkout' })).toHaveLength(3);
        expect(blockedEvents(findings, { query: 'unrelated' })).toEqual([]);
    });

    it('lists only repositories that have a blocked event', () => {
        expect(blockedRepositories(findings)).toEqual(['acme/api', 'acme/web']);
        expect(blockedRepositories([findings[2]!])).toEqual([]);
    });
});
