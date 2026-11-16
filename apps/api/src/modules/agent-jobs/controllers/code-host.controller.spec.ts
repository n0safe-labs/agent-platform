import { describe, expect, it } from 'vitest';
import { mirrorCommentMarker, mirrorStoreKey, mirrorTicketBody, type TicketMirrorRecord } from './code-host.controller';

const record: TicketMirrorRecord = {
    platform: 'jira',
    scope: 'PROJ',
    number: 12,
    url: null,
    ref: 'PROJ-12',
    platformName: 'Jira',
    targetPlatform: 'github',
    targetScope: 'acme/app',
    targetNumber: 7,
    targetUrl: 'https://github.com/acme/app/issues/7',
    targetRef: 'acme/app#7',
    targetPlatformName: 'GitHub',
    createdAt: '2026-01-01T00:00:00Z',
};

describe('cross-platform ticket mirror helpers', () => {
    it('keys a record by the item, so both plugins find their own side', () => {
        expect(mirrorStoreKey('acme/app', 7)).toBe('ticket-mirror:acme/app:7');
        expect(mirrorStoreKey('PROJ', 12)).toBe('ticket-mirror:PROJ:12');
    });

    it('builds a stable marker for the idempotent link comment', () => {
        expect(mirrorCommentMarker(record)).toBe('<!-- ticket-mirror:github:acme/app#7 -->');
    });

    it('keeps the original body and says where the ticket came from', () => {
        const body = mirrorTicketBody({ body: 'It breaks on login', ref: 'PROJ-12', platformName: 'Jira' });
        expect(body).toContain('It breaks on login');
        expect(body).toContain('Mirrored from **PROJ-12** on Jira');
        expect(mirrorTicketBody({ body: '   ', ref: 'PROJ-12', platformName: 'Jira' })).toBe(
            'Mirrored from **PROJ-12** on Jira. Status changes are shown on both tickets.',
        );
    });
});
