import { describe, expect, it } from 'vitest';
import { slackDeliveryAuthentic, slackSignature } from './slack-signature';
import { parseSlackCommand } from './slack-command';

const SECRET = 'slack-signing-secret';
const body = 'token=abc&text=job+acme%2Fapp+fix+it&user_name=ada';

describe('slack signatures', () => {
    it('accepts a fresh signature over the exact body and refuses a changed one', () => {
        const timestamp = '1700000000';
        const signature = slackSignature(SECRET, timestamp, body);
        const headers = { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature };
        expect(slackDeliveryAuthentic(SECRET, { headers, rawBody: body }, 1700000001)).toBe(true);
        expect(slackDeliveryAuthentic(SECRET, { headers, rawBody: `${body}&x=1` }, 1700000001)).toBe(false);
        expect(slackDeliveryAuthentic(SECRET, { headers, rawBody: body }, 1700000000 + 5 * 60 + 1)).toBe(false);
        expect(slackDeliveryAuthentic('', { headers, rawBody: body }, 1700000001)).toBe(false);
    });
});

describe('slack commands', () => {
    it('reads the action, the project and the request', () => {
        expect(parseSlackCommand('triage PROJ the login page is slow')).toEqual({
            action: 'triage',
            project: 'PROJ',
            request: 'the login page is slow',
        });
        expect(parseSlackCommand('acme/app fix the flaky test')).toMatchObject({ action: 'job', project: 'acme/app' });
        expect(parseSlackCommand('learn the auth flow', { project: 'acme/app' })).toEqual({
            action: 'learn',
            project: 'acme/app',
            request: 'the auth flow',
        });
    });

    it('refuses an empty or project-less request instead of guessing', () => {
        expect(parseSlackCommand('')).toHaveProperty('error');
        expect(parseSlackCommand('fix it', { project: null })).toHaveProperty('error');
        expect(parseSlackCommand('job', { project: 'acme/app' })).toHaveProperty('error');
    });
});
