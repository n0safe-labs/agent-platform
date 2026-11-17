import { describe, expect, it } from 'vitest';
import { connectionState, primaryLabel, type ConnectionFacts } from './connection-health';

const base: ConnectionFacts = {
    enabled: true,
    configured: true,
    warnings: [],
    statusError: null,
    healthError: null,
    auth: { ok: true, message: 'Authenticated as atlas' },
    gapPermissions: [],
};

describe('connectionState', () => {
    it('says Off for a platform that is not turned on, whatever else is true', () => {
        expect(connectionState({ ...base, enabled: false, statusError: 'nope' })).toEqual({ tone: 'plain', label: 'Off' });
    });

    it('reports the read error before guessing anything else', () => {
        expect(connectionState({ ...base, configured: false, statusError: 'boom' })).toMatchObject({ tone: 'err', label: 'Not readable', detail: 'boom' });
    });

    it('asks for the bot when none is configured', () => {
        expect(connectionState({ ...base, configured: false })).toMatchObject({ tone: 'warn', label: 'Not configured' });
    });

    it('does not call an unauthenticated platform connected', () => {
        expect(connectionState({ ...base, auth: { ok: false, message: 'token expired' } })).toMatchObject({ tone: 'err', label: 'Not authenticated', detail: 'token expired' });
    });

    it('surfaces a warning before missing grants', () => {
        expect(connectionState({ ...base, warnings: ['Webhook unreachable'], gapPermissions: ['issues'] })).toMatchObject({ tone: 'warn', label: 'Needs attention' });
    });

    it('lists the missing grants', () => {
        expect(connectionState({ ...base, gapPermissions: ['issues', 'contents'] })).toMatchObject({ tone: 'warn', label: 'Missing grants', detail: 'issues, contents' });
    });

    it('says Not reported when health is absent, never Connected', () => {
        expect(connectionState({ ...base, auth: undefined })).toMatchObject({ tone: 'plain', label: 'Not reported' });
    });

    it('is Connected only when auth said yes', () => {
        expect(connectionState(base)).toMatchObject({ tone: 'ok', label: 'Connected' });
    });
});

describe('primaryLabel', () => {
    it('connects until configured, then configures', () => {
        expect(primaryLabel({ enabled: false, configured: false })).toBe('Connect');
        expect(primaryLabel({ enabled: true, configured: false })).toBe('Connect');
        expect(primaryLabel({ enabled: true, configured: true })).toBe('Configure');
    });
});
