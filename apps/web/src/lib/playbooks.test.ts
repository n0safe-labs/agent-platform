import { describe, expect, it } from 'vitest';
import type { PlaybookVariable, PlaybookView } from '@agent-platform/api-contracts';
import { draftOf, draftProblem, draftToInput, emptyVariable, extractKeys, groupByCategory, initialValues, insertPlaceholder, keyFromLabel, moveItem, newDraft, parseOptions, pullRequestRef, repositoryOfPullRequest, repositoryValue, searchPlaybooks, templateIssues, valueErrors, cleanValues } from './playbooks';

const variable = (key: string, type: PlaybookVariable['type'] = 'text', extra: Partial<PlaybookVariable> = {}): PlaybookVariable => ({ key, label: key, type, required: false, default: null, options: [], help: '', ...extra });
const view = (over: Partial<PlaybookView> = {}): PlaybookView => ({ id: '1', slug: 's', name: 'N', description: 'd', category: 'General', icon: null, mode: 'review', instruction: 'x {{a}}', variables: [variable('a')], targetVariable: null, environmentVariable: null, scope: 'global', builtin: false, enabled: true, createdBy: 'me', createdAt: '', updatedAt: '', ...over });

describe('template checks', () => {
    it('finds keys, unknown, unused and malformed placeholders', () => {
        expect(extractKeys('{{a}} {{ b|default:x }} {{a}}')).toEqual(['a', 'b']);
        expect(templateIssues('{{a}} {{zzz}} {{a.b}}', [{ key: 'a' }, { key: 'unused' }])).toEqual({ unknown: ['zzz'], malformed: ['{{a.b}}'], unused: ['unused'] });
    });
    it('inserts a placeholder at the caret or over the selection', () => {
        expect(insertPlaceholder('ab', 'x', 1)).toEqual({ text: 'a{{x}}b', caret: 6 });
        expect(insertPlaceholder('abcd', 'x', 1, 3)).toEqual({ text: 'a{{x}}d', caret: 6 });
        expect(insertPlaceholder('ab', 'x', 99).text).toBe('ab{{x}}');
    });
});

describe('variables', () => {
    it('writes keys from labels without clashes', () => {
        expect(keyFromLabel('Pull request')).toBe('pull_request');
        expect(keyFromLabel('Pull request', ['pull_request'])).toBe('pull_request_2');
        expect(keyFromLabel('2 days')).toMatch(/^[a-z]/);
        expect(emptyVariable(['value']).key).toBe('value_2');
    });
    it('moves and parses', () => {
        expect(moveItem([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
        expect(moveItem([1, 2, 3], 0, 5)).toEqual([1, 2, 3]);
        expect(parseOptions('a, b\nb,, c')).toEqual(['a', 'b', 'c']);
    });
});

describe('gallery', () => {
    const list = [view({ name: 'Zeta', category: 'Security' }), view({ name: 'Alpha', category: 'Security' }), view({ name: 'Beta', category: 'Operations', description: 'incident' })];
    it('groups by category, sorted', () => {
        expect(groupByCategory(list).map((g) => [g.category, g.items.map((i) => i.name)])).toEqual([['Operations', ['Beta']], ['Security', ['Alpha', 'Zeta']]]);
    });
    it('searches every word across name, description and category', () => {
        expect(searchPlaybooks(list, 'secu alpha').map((p) => p.name)).toEqual(['Alpha']);
        expect(searchPlaybooks(list, 'incident').map((p) => p.name)).toEqual(['Beta']);
        expect(searchPlaybooks(list, '')).toHaveLength(3);
    });
});

describe('the run form', () => {
    const vars = [variable('repo', 'repository', { required: true }), variable('days', 'number', { default: '7' }), variable('mode', 'select', { options: ['a', 'b'] }), variable('pr', 'pull_request')];
    it('starts from the defaults and sends only filled values', () => {
        expect(initialValues(vars)).toEqual({ repo: '', days: '7', mode: '', pr: '' });
        expect(cleanValues(vars, { repo: ' a/b ', days: '', mode: '' })).toEqual({ repo: 'a/b' });
    });
    it('reports what is wrong by key', () => {
        expect(valueErrors(vars, { repo: '', days: 'x', mode: 'c', pr: '12' })).toEqual({ repo: 'Required.', days: 'Enter a number.', mode: 'Pick one of the options.', pr: 'Pick one, or write owner/name#123 or paste a link.' });
        expect(valueErrors(vars, { repo: 'acme/shop', days: '7', pr: 'acme/shop#4' })).toEqual({});
        expect(valueErrors(vars, { repo: 'nope' }).repo).toContain('owner/name');
    });
    it('builds and reads pull request references and repository values', () => {
        expect(pullRequestRef('acme/shop', 4)).toBe('acme/shop#4');
        expect(repositoryOfPullRequest('github:acme/shop#4')).toBe('github:acme/shop');
        expect(repositoryOfPullRequest('https://x/y/pull/1')).toBe('');
        expect(repositoryValue({ platform: 'github', id: 'a/b' }, true)).toBe('github:a/b');
        expect(repositoryValue({ platform: 'github', id: 'a/b' }, false)).toBe('a/b');
    });
});

describe('the editor', () => {
    it('refuses what the server refuses', () => {
        const draft = { ...newDraft(), name: 'Check', instruction: 'Look {{a}}', variables: [variable('a')] };
        expect(draftProblem(draft)).toBeNull();
        expect(draftProblem({ ...draft, name: '' })).toContain('name');
        expect(draftProblem({ ...draft, instruction: 'Look {{b}}' })).toContain('{{b}}');
        expect(draftProblem({ ...draft, instruction: '{{a|upper}}' })).toContain('plain');
        expect(draftProblem({ ...draft, variables: [variable('a'), variable('a')] })).toContain('twice');
        expect(draftProblem({ ...draft, variables: [variable('a', 'select')] })).toContain('options');
        expect(draftProblem({ ...draft, targetVariable: 'a' })).toContain('target');
        expect(draftProblem({ ...draft, variables: [variable('Bad Key')] })).toContain('valid key');
    });
    it('round-trips a playbook into an input', () => {
        const draft = draftOf(view({ icon: 'bug', targetVariable: null }));
        expect(draftToInput(draft)).toMatchObject({ name: 'N', icon: 'bug', targetVariable: null, scope: 'global', mode: 'review' });
        expect(draftToInput({ ...draft, icon: ' ' }).icon).toBeNull();
    });
});
