import { describe, expect, it } from 'vitest';
import type { PlaybookVariableDef } from '@/config/drizzle/schema';
import { buildPlaybookRequest, effectiveValues, valueProblems } from './playbook-request';

const def = (key: string, type: PlaybookVariableDef['type'], extra: Partial<PlaybookVariableDef> = {}): PlaybookVariableDef => ({ key, label: key, type, required: false, default: null, options: [], help: '', ...extra });
const pb = (over: Partial<Parameters<typeof buildPlaybookRequest>[0]> = {}) => ({ mode: 'investigate', scope: 'global', variables: [def('repository', 'repository')], targetVariable: 'repository', environmentVariable: null, ...over });

describe('buildPlaybookRequest', () => {
    it('repository variable: a repository target and the repository', () => {
        expect(buildPlaybookRequest(pb(), { repository: 'acme/shop' }, 'do it')).toEqual({ request: { target: { type: 'repository', paths: [] }, mode: 'investigate', instruction: 'do it', repository: 'acme/shop' } });
    });
    it('pull request variable: the number, and the repository inside the value', () => {
        const p = pb({ mode: 'review', variables: [def('pr', 'pull_request')], targetVariable: 'pr' });
        expect(buildPlaybookRequest(p, { pr: 'github:acme/shop#42' }, 'i')).toMatchObject({ request: { mode: 'review', repository: 'github:acme/shop', target: { type: 'pull_request', number: 42 } } });
    });
    it('a link becomes a url target with no repository to guess', () => {
        const p = pb({ variables: [def('pr', 'pull_request')], targetVariable: 'pr' });
        const out = buildPlaybookRequest(p, { pr: 'https://github.com/acme/shop/pull/3' }, 'i');
        expect(out).toEqual({ request: { target: { type: 'url', url: 'https://github.com/acme/shop/pull/3' }, mode: 'investigate', instruction: 'i' } });
    });
    it('no target variable: a task, working in the first repository variable, with the environment', () => {
        const p = pb({ mode: 'test', variables: [def('text', 'text'), def('repo', 'repository'), def('env', 'environment')], targetVariable: null, environmentVariable: 'env' });
        expect(buildPlaybookRequest(p, { repo: 'a/b', env: 'staging' }, 'i')).toEqual({ request: { target: { type: 'task' }, mode: 'test', instruction: 'i', repository: 'a/b', environment: 'staging' } });
    });
    it('falls back to the playbook scope, and refuses when there is nowhere to work', () => {
        const p = pb({ scope: 'github:acme/shop', variables: [def('q', 'text')], targetVariable: null });
        expect(buildPlaybookRequest(p, { q: 'x' }, 'i')).toMatchObject({ request: { target: { type: 'task' }, platform: 'github', scope: 'acme/shop' } });
        expect(buildPlaybookRequest(pb({ variables: [def('q', 'text')], targetVariable: null }), {}, 'i')).toHaveProperty('error');
    });
    it('rejects a pull request value that is neither a reference nor a link', () => {
        expect(buildPlaybookRequest(pb({ variables: [def('pr', 'pull_request')], targetVariable: 'pr' }), { pr: '42' }, 'i')).toHaveProperty('error');
    });
});

describe('values', () => {
    it('fills defaults and cleans', () => {
        expect(effectiveValues([def('days', 'number', { default: '7' }), def('n', 'text')], { n: ' x\n' })).toEqual({ days: '7', n: 'x' });
    });
    it('checks kinds', () => {
        const vars = [def('n', 'number'), def('s', 'select', { options: ['a', 'b'] }), def('r', 'repository')];
        expect(valueProblems(vars, { n: 'x' })).toContain('number');
        expect(valueProblems(vars, { s: 'c' })).toContain('one of');
        expect(valueProblems(vars, { r: 'nope' })).toContain('owner/name');
        expect(valueProblems(vars, { n: '5', s: 'a', r: 'a/b' })).toBeNull();
    });
});
