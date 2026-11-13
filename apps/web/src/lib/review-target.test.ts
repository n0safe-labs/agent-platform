import { describe, expect, it } from 'vitest';
import { NO_FIELDS, buildReviewRequest, buildTarget, parsePaths, parseRepository, parseShas, summariseTarget } from './review-target';

const empty = NO_FIELDS;

describe('parseShas', () => {
    it('splits on spaces, commas and new lines, and drops duplicates', () => {
        expect(parseShas('abc1234, def5678\nabc1234  0123456789abcdef;')).toEqual(['abc1234', 'def5678', '0123456789abcdef']);
        expect(parseShas('  \n ')).toEqual([]);
    });
});

describe('buildTarget', () => {
    it('reads a number with or without a hash', () => {
        expect(buildTarget('ticket', { ...empty, number: '#42' })).toEqual({ target: { type: 'ticket', number: 42 } });
        expect(buildTarget('pull_request', { ...empty, number: 'x' })).toHaveProperty('error');
    });
    it('keeps the previous tag only when given', () => {
        expect(buildTarget('release', { ...empty, tag: 'v1' })).toEqual({ target: { type: 'release', tag: 'v1' } });
        expect(buildTarget('release', { ...empty, tag: 'v2', previousTag: 'v1' })).toEqual({ target: { type: 'release', tag: 'v2', previousTag: 'v1' } });
        expect(buildTarget('release', empty)).toHaveProperty('error');
    });
    it('needs both ends of a range', () => {
        expect(buildTarget('range', { ...empty, base: 'main' })).toHaveProperty('error');
        expect(buildTarget('range', { ...empty, base: 'main', head: 'feat' })).toEqual({ target: { type: 'range', base: 'main', head: 'feat' } });
    });
    it('rejects what is not a commit id', () => {
        expect(buildTarget('commits', { ...empty, commits: 'abc1234 nope' })).toHaveProperty('error');
        expect(buildTarget('commits', { ...empty, commits: 'abc1234 def5678' })).toEqual({ target: { type: 'commits', shas: ['abc1234', 'def5678'] } });
    });
});

describe('buildTarget, the other kinds', () => {
    it('takes any web link', () => {
        expect(buildTarget('url', { ...empty, url: ' https://github.com/o/r/pull/3 ' })).toEqual({ target: { type: 'url', url: 'https://github.com/o/r/pull/3' } });
        expect(buildTarget('url', { ...empty, url: 'javascript:alert(1)' })).toHaveProperty('error');
        expect(buildTarget('url', empty)).toHaveProperty('error');
    });
    it('reads a repository with an optional ref and paths', () => {
        expect(parsePaths('src/a.ts, src/b.ts\nsrc/a.ts')).toEqual(['src/a.ts', 'src/b.ts']);
        expect(buildTarget('repository', empty)).toEqual({ target: { type: 'repository', paths: [] } });
        expect(buildTarget('repository', { ...empty, ref: 'main', paths: 'src' })).toEqual({ target: { type: 'repository', ref: 'main', paths: ['src'] } });
        expect(buildTarget('repository', { ...empty, ref: 'a..b' })).toHaveProperty('error');
    });
    it('needs the patch or the document text', () => {
        expect(buildTarget('diff', empty)).toHaveProperty('error');
        expect(buildTarget('diff', { ...empty, patch: 'diff --git a b', title: ' fix ' })).toEqual({ target: { type: 'diff', title: 'fix', patch: 'diff --git a b' } });
        expect(buildTarget('text', empty)).toHaveProperty('error');
        expect(buildTarget('text', { ...empty, body: 'ADR' })).toEqual({ target: { type: 'text', title: '', body: 'ADR' } });
    });
    it('a task has no target', () => {
        expect(buildTarget('task', empty)).toEqual({ target: { type: 'task' } });
    });
});

describe('parseRepository', () => {
    it('accepts owner/name, with a platform prefix, and a pasted address', () => {
        expect(parseRepository('owner/repo')).toEqual({ repository: 'owner/repo' });
        expect(parseRepository('github:owner/repo')).toEqual({ repository: 'github:owner/repo' });
        expect(parseRepository('https://github.com/owner/repo.git')).toEqual({ repository: 'owner/repo' });
        expect(parseRepository('nope')).toHaveProperty('error');
        expect(parseRepository('')).toHaveProperty('error');
    });
});

describe('buildReviewRequest', () => {
    const base = { mode: 'review' as const, kind: 'pull_request' as const, fields: { ...empty, number: '5' }, place: undefined, repository: '', instruction: '', environment: '', focus: '', reportTo: '' };
    it('needs a project or a repository', () => {
        expect(buildReviewRequest(base)).toHaveProperty('error');
        expect(buildReviewRequest({ ...base, repository: 'o/r' })).toEqual({ request: { target: { type: 'pull_request', number: 5 }, mode: 'review', repository: 'o/r' } });
        expect(buildReviewRequest({ ...base, place: { platform: 'github', id: 'o/r' }, repository: 'x/y' })).toEqual({ request: { target: { type: 'pull_request', number: 5 }, mode: 'review', platform: 'github', scope: 'o/r' } });
    });
    it('a task needs words, and the environment only counts when testing', () => {
        expect(buildReviewRequest({ ...base, kind: 'task', repository: 'o/r' })).toHaveProperty('error');
        expect(buildReviewRequest({ ...base, kind: 'task', repository: 'o/r', instruction: 'check the nightly job', mode: 'investigate', environment: 'staging' })).toEqual({ request: { target: { type: 'task' }, mode: 'investigate', repository: 'o/r', instruction: 'check the nightly job' } });
        expect(buildReviewRequest({ ...base, repository: 'o/r', mode: 'test', environment: 'staging', reportTo: '#7' })).toMatchObject({ request: { environment: 'staging', reportTo: 7 } });
        expect(buildReviewRequest({ ...base, repository: 'o/r', reportTo: 'x' })).toHaveProperty('error');
    });
});

describe('summariseTarget, the other kinds', () => {
    it('describes them', () => {
        expect(summariseTarget({ type: 'url', url: 'https://x.io/1' })).toBe('Link https://x.io/1');
        expect(summariseTarget({ type: 'repository', ref: 'main', paths: ['a', 'b'] })).toBe('Repository at main · 2 paths');
        expect(summariseTarget({ type: 'diff', title: '', patch: 'x' })).toBe('Pasted patch');
        expect(summariseTarget({ type: 'text', title: 'ADR 4', body: 'x' })).toBe('Document: ADR 4');
        expect(summariseTarget({ type: 'task' })).toBe('A task');
    });
});

describe('summariseTarget', () => {
    it('describes each kind', () => {
        expect(summariseTarget({ type: 'release', tag: 'v1.4.0', previousTag: 'v1.3.2' })).toBe('Release v1.4.0 since v1.3.2');
        expect(summariseTarget({ type: 'commits', shas: ['abc1234', 'def5678', 'aaaaaaa'] })).toBe('3 commits');
        expect(summariseTarget({ type: 'range', base: 'a', head: 'b' })).toBe('Changes from a to b');
        expect(summariseTarget(null, 'pull_request')).toBe('pull request');
    });
});
