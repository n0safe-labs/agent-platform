import { describe, expect, it } from 'vitest';
import { environmentStatus, excerpt, initial, intentMeta, isTerminalState, isWebUrl, kindTone, platformKind, projectScope, refusedWho, savedLabel, shortUrl, testResult } from './view-models';

describe('job card view-model', () => {
    it('maps intents to a ribbon and falls back to Job', () => {
        expect(intentMeta('review')).toMatchObject({ label: 'Review', tone: 'info' });
        expect(intentMeta('test').label).toBe('Test');
        expect(intentMeta('investigate').label).toBe('Investigation');
        expect(intentMeta('message')).toMatchObject({ kind: 'message', label: 'Job' });
        expect(intentMeta('weird').kind).toBe('message');
    });
    it('cuts summaries on a word boundary', () => {
        expect(excerpt('short', 50)).toEqual({ text: 'short', cut: false });
        const cut = excerpt('alpha beta gamma delta epsilon', 20);
        expect(cut.cut).toBe(true);
        expect(cut.text.endsWith('…')).toBe(true);
        expect(cut.text.length).toBeLessThanOrEqual(21);
        expect(excerpt(null)).toEqual({ text: '', cut: false });
    });
    it('knows terminal states', () => {
        expect(isTerminalState('SUCCEEDED')).toBe(true);
        expect(isTerminalState('RUNNING')).toBe(false);
    });
});

describe('environment card view-model', () => {
    it('reads status, kind and last test result', () => {
        expect(environmentStatus('healthy').tone).toBe('ok');
        expect(environmentStatus('down').tone).toBe('err');
        expect(environmentStatus('degraded').tone).toBe('warn');
        expect(environmentStatus('').label).toBe('unknown');
        expect(kindTone('production')).toBe('err');
        expect(kindTone('staging')).toBe('warn');
        expect(kindTone('preview')).toBe('info');
        expect(testResult('')).toBeNull();
        expect(testResult('failed: checkout')?.tone).toBe('err');
        expect(testResult('passed 12/12')?.tone).toBe('ok');
        expect(testResult('never tested')?.tone).toBe('plain');
    });
    it('only opens web addresses and shortens them for buttons', () => {
        expect(isWebUrl('https://app.example.com/x')).toBe(true);
        expect(isWebUrl('javascript:alert(1)')).toBe(false);
        expect(shortUrl('https://app.example.com/')).toBe('app.example.com');
        expect(shortUrl('https://app.example.com/a/b?q=1')).toBe('app.example.com/a/b');
        expect(shortUrl('not a url')).toBe('not a url');
    });
});

describe('project, saved and refused view-models', () => {
    it('builds tiles and scopes', () => {
        expect(initial('  _shop')).toBe('S');
        expect(platformKind('GitHub')).toBe('github');
        expect(platformKind('gitlab-self')).toBe('gitlab');
        expect(platformKind(null)).toBe('other');
        expect(projectScope({ label: 'a/b', platform: 'github' })).toBe('github:a/b');
        expect(projectScope({ label: 'a/b', platform: null })).toBeNull();
    });
    it('labels saved things', () => {
        expect(savedLabel('memory')).toBe('Remembered');
        expect(savedLabel('other')).toBe('Saved');
    });
    it('says who can do a refused thing', () => {
        expect(refusedWho('Only an admin can change production.')).toBe('an administrator');
        expect(refusedWho('This needs the owner.')).toBe('an owner');
        expect(refusedWho('Not allowed.')).toBeNull();
    });
});
