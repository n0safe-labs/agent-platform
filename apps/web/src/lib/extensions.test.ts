import { describe, expect, it } from 'vitest';
import { barHeights, callsLabel, featureLabel, permissionText, toggled } from './extensions';

describe('permissionText', () => {
    it('explains each permission', () => {
        expect(permissionText('tools')).toBe('Give agents extra tools');
        expect(permissionText('ui')).toBe('Add pages to the dashboard');
        expect(permissionText('events')).toBe('Hear about jobs and agent activity');
        expect(permissionText('prompt')).toBe('Add text to what agents are told');
    });
    it('names the hosts it may call', () => {
        expect(permissionText('network', ['api.a.dev', 'b.dev'])).toBe('Call these hosts: api.a.dev, b.dev');
        expect(permissionText('network')).toBe('Call other servers on the network');
    });
});

describe('featureLabel', () => {
    it('uses friendly names for known features', () => {
        expect(featureLabel('knowledge_search')).toBe('Knowledge search');
        expect(featureLabel('capability_request')).toBe('Asking for more access');
    });
    it('shows plugin tools as "plugin · tool"', () => {
        expect(featureLabel('ext:jira:create_ticket')).toBe('jira · create_ticket');
        expect(featureLabel('ext:jira')).toBe('jira');
    });
    it('makes unknown ids readable', () => {
        expect(featureLabel('some_new_thing')).toBe('Some new thing');
    });
});

describe('barHeights', () => {
    it('scales to the busiest day', () => {
        expect(barHeights([0, 5, 10])).toEqual([0, 0.5, 1]);
    });
    it('stays flat when nothing happened', () => {
        expect(barHeights([0, 0])).toEqual([0, 0]);
        expect(barHeights([])).toEqual([]);
    });
});

describe('callsLabel', () => {
    it('says what happened', () => {
        expect(callsLabel(0, 0)).toBe('No calls in 7 days');
        expect(callsLabel(1, 0)).toBe('1 call');
        expect(callsLabel(4, 2)).toBe('4 calls, 2 failed');
    });
});

describe('toggled', () => {
    it('adds and removes once', () => {
        expect(toggled(['a'], 'b', true)).toEqual(['a', 'b']);
        expect(toggled(['a', 'b'], 'a', true)).toEqual(['b', 'a']);
        expect(toggled(['a', 'b'], 'a', false)).toEqual(['b']);
    });
});
