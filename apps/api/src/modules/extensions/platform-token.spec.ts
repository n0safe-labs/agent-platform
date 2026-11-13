import { describe, expect, it } from 'vitest';
import { secretFrom, signFrameToken, signPlatformToken, verifyFrameToken, verifyPlatformToken } from './platform-token';

const secret = secretFrom('ab'.repeat(32), 'test');
const JOB = '11111111-2222-3333-4444-555555555555';

describe('platform token', () => {
    it('round-trips for the job it was issued for', () => {
        const token = signPlatformToken(secret, JOB, 1_000_000);
        expect(token.startsWith(`${JOB}.`)).toBe(true);
        expect(verifyPlatformToken(secret, token, 1_000_000 + 1000)).toBe(JOB);
    });

    it('expires after 24 hours', () => {
        const token = signPlatformToken(secret, JOB, 0);
        expect(verifyPlatformToken(secret, token, 24 * 3600 * 1000 - 1000)).toBe(JOB);
        expect(verifyPlatformToken(secret, token, 24 * 3600 * 1000 + 1000)).toBeNull();
    });

    it('rejects a tampered expiry, a swapped job id and a wrong secret', () => {
        const token = signPlatformToken(secret, JOB, 0);
        const [job, expiry, mac] = token.split('.');
        expect(verifyPlatformToken(secret, `${job}.${Number(expiry) + 99999}.${mac}`, 0)).toBeNull();
        expect(verifyPlatformToken(secret, `99999999-2222-3333-4444-555555555555.${expiry}.${mac}`, 0)).toBeNull();
        expect(verifyPlatformToken(secretFrom('cd'.repeat(32), 'test'), token, 0)).toBeNull();
        expect(verifyPlatformToken(secret, 'garbage', 0)).toBeNull();
        expect(verifyPlatformToken(secret, `${job}.${expiry}.${'0'.repeat(64)}`, 0)).toBeNull();
    });

    it('does not accept a token signed for another purpose', () => {
        const other = secretFrom('ab'.repeat(32), 'other');
        expect(verifyPlatformToken(secret, signPlatformToken(other, JOB, 0), 0)).toBeNull();
    });
});

describe('frame token', () => {
    const bind = { pluginId: 'x', panelId: 'p', viewer: 'admin:ann', jobId: undefined };

    it('is bound to plugin, panel, viewer and job, and lives 60 seconds', () => {
        const token = signFrameToken(secret, bind, 0);
        expect(verifyFrameToken(secret, token, bind, 59_000)).toBe(true);
        expect(verifyFrameToken(secret, token, bind, 61_000)).toBe(false);
        expect(verifyFrameToken(secret, token, { ...bind, pluginId: 'y' }, 0)).toBe(false);
        expect(verifyFrameToken(secret, token, { ...bind, panelId: 'q' }, 0)).toBe(false);
        expect(verifyFrameToken(secret, token, { ...bind, viewer: 'admin:bob' }, 0)).toBe(false);
        expect(verifyFrameToken(secret, token, { ...bind, jobId: JOB }, 0)).toBe(false);
        expect(verifyFrameToken(secret, 'nope', bind, 0)).toBe(false);
    });
});
