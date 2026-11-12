import { describe, expect, it } from 'vitest';
import { bearerFrom, parseCookies } from './auth.middleware';

describe('request credential parsing', () => {
    it('parses cookies, decodes values, ignores junk, and the FIRST duplicate wins', () => {
        expect(parseCookies('a=1; ap_session=aps_x%2Fy; b')).toEqual({ a: '1', ap_session: 'aps_x/y' });
        expect(parseCookies('ap_session=first; ap_session=second').ap_session).toBe('first');
        expect(parseCookies(undefined)).toEqual({});
        expect(parseCookies('bad=%E0%A4%A')).toEqual({});
    });
    it('extracts a Bearer token only in the exact form', () => {
        expect(bearerFrom('Bearer apt_abc')).toBe('apt_abc');
        expect(bearerFrom('bearer apt_abc')).toBe('apt_abc');
        for (const bad of [undefined, '', 'Basic abc', 'Bearer', 'Bearer a b', 'apt_abc']) expect(bearerFrom(bad as string | undefined), String(bad)).toBeUndefined();
    });
});
