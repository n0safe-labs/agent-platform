import { describe, expect, it } from 'vitest';
import { checkoutRef, describeTarget, jobTargetType, jobTitle, requestText, parseReviewTarget, storedBody, targetInstruction, targetNumber, type ReviewTarget } from './review-target';

describe('review targets', () => {
    it('accepts each kind of target', () => {
        expect(parseReviewTarget({ type: 'ticket', number: 4 })).toEqual({ type: 'ticket', number: 4 });
        expect(parseReviewTarget({ type: 'release', tag: 'v1.4.0', previousTag: 'v1.3.2' })).toBeTruthy();
        expect(parseReviewTarget({ type: 'range', base: 'main', head: 'release/1.4' })).toBeTruthy();
        expect(parseReviewTarget({ type: 'commits', shas: ['abc1234', 'DEADBEEF00'] })).toBeTruthy();
    });

    it('refuses refs that could be read as options or contain a range operator', () => {
        expect(parseReviewTarget({ type: 'release', tag: '--upload-pack=evil' })).toBeNull();
        expect(parseReviewTarget({ type: 'range', base: 'main', head: 'a..b' })).toBeNull();
        expect(parseReviewTarget({ type: 'range', base: 'main', head: 'a b' })).toBeNull();
        expect(parseReviewTarget({ type: 'range', base: '', head: 'a' })).toBeNull();
    });

    it('refuses empty or malformed commit lists', () => {
        expect(parseReviewTarget({ type: 'commits', shas: [] })).toBeNull();
        expect(parseReviewTarget({ type: 'commits', shas: ['not-a-sha'] })).toBeNull();
        expect(parseReviewTarget({ type: 'commits', shas: Array.from({ length: 101 }, () => 'abcdef1') })).toBeNull();
    });

    it('describes targets and maps them to job fields', () => {
        const release = { type: 'release', tag: 'v2', previousTag: 'v1' } as const;
        expect(describeTarget(release)).toBe('release v2 (since v1)');
        expect(jobTargetType(release)).toBe('release');
        expect(jobTargetType({ type: 'ticket', number: 1 })).toBe('issue');
        expect(jobTargetType({ type: 'range', base: 'a', head: 'b' })).toBe('commits');
        expect(checkoutRef(release)).toBe('v2');
        expect(checkoutRef({ type: 'commits', shas: ['aaaaaaa', 'bbbbbbb'] })).toBe('bbbbbbb');
        expect(checkoutRef({ type: 'ticket', number: 1 })).toBeNull();
        expect(targetNumber({ type: 'pull_request', number: 9 })).toBe(9);
        expect(targetNumber(release)).toBe(0);
        expect(targetInstruction(release)).toContain('v1');
    });
});

import { jobTargetColumn, reviewRequestOf } from './review-target';

describe('the new kinds of target', () => {
    it('accepts urls, repositories, patches, documents and plain tasks', () => {
        expect(parseReviewTarget({ type: 'url', url: 'https://github.com/acme/api/pull/4' })).toBeTruthy();
        expect(parseReviewTarget({ type: 'url', url: 'not a url' })).toBeNull();
        expect(parseReviewTarget({ type: 'repository' })).toEqual({ type: 'repository', paths: [] });
        expect(parseReviewTarget({ type: 'repository', ref: 'release/1.4', paths: ['src/auth'] })).toEqual({ type: 'repository', ref: 'release/1.4', paths: ['src/auth'] });
        expect(parseReviewTarget({ type: 'repository', ref: '--evil' })).toBeNull();
        expect(parseReviewTarget({ type: 'diff', patch: 'diff --git a/x b/x' })).toEqual({ type: 'diff', title: '', patch: 'diff --git a/x b/x' });
        expect(parseReviewTarget({ type: 'text', title: 'ADR 7', body: 'We will…' })).toBeTruthy();
        expect(parseReviewTarget({ type: 'task' })).toEqual({ type: 'task' });
    });

    it('bounds what is stored on the job', () => {
        expect(parseReviewTarget({ type: 'diff', patch: 'x'.repeat(200_000) })).toBeTruthy();
        expect(parseReviewTarget({ type: 'diff', patch: 'x'.repeat(200_001) })).toBeNull();
        expect(parseReviewTarget({ type: 'diff', patch: '' })).toBeNull();
        expect(parseReviewTarget({ type: 'text', body: 'x'.repeat(60_001) })).toBeNull();
        expect(parseReviewTarget({ type: 'repository', paths: Array.from({ length: 31 }, () => 'a') })).toBeNull();
    });

    it('describes them and maps them to job fields', () => {
        const repo: ReviewTarget = { type: 'repository', ref: 'v2', paths: ['a', 'b'] };
        expect(describeTarget(repo)).toBe('repository @ v2 (2 paths)');
        expect(describeTarget({ type: 'diff', title: 'fix login', patch: 'x' })).toBe('patch: fix login');
        expect(describeTarget({ type: 'text', title: '', body: 'x' })).toBe('document');
        expect(describeTarget({ type: 'task' })).toBe('task');
        expect(jobTargetType(repo)).toBe('repository');
        expect(jobTargetType({ type: 'diff', title: '', patch: 'x' })).toBe('diff');
        expect(jobTargetType({ type: 'text', title: '', body: 'x' })).toBe('text');
        expect(jobTargetType({ type: 'task' })).toBe('task');
        expect(checkoutRef(repo)).toBe('v2');
        expect(checkoutRef({ type: 'repository', paths: [] })).toBeNull();
        expect(checkoutRef({ type: 'task' })).toBeNull();
        expect(targetNumber(repo)).toBe(0);
        expect(targetInstruction(repo)).toContain('a, b');
        expect(targetInstruction({ type: 'diff', title: 'fix', patch: 'x' })).toContain('“fix”');
        expect(targetInstruction({ type: 'task' })).toContain('instruction');
    });

    it('keeps a stored patch or document readable from the job column', () => {
        const options = { mode: 'review', instruction: null, environment: null, focus: null, reportTo: null } as const;
        const diff = jobTargetColumn({ type: 'diff', title: 't', patch: 'PATCH' }, options);
        expect(storedBody(diff)).toEqual({ patch: 'PATCH', body: null, title: 't' });
        expect(storedBody(jobTargetColumn({ type: 'text', title: '', body: 'DOC' }, options))).toEqual({ patch: null, body: 'DOC', title: '' });
        expect(storedBody(jobTargetColumn({ type: 'task' }, options))).toEqual({ patch: null, body: null, title: '' });
        expect(storedBody(null)).toEqual({ patch: null, body: null, title: '' });
    });
});

describe('the job target column', () => {
    it('keeps the target and the request together, and reads each back', () => {
        const column = jobTargetColumn({ type: 'release', tag: 'v2' }, { mode: 'test', instruction: 'check checkout', environment: 'staging', focus: 'login', reportTo: 12 });
        expect(parseReviewTarget(column)).toEqual({ type: 'release', tag: 'v2' });
        expect(reviewRequestOf(column)).toEqual({ mode: 'test', instruction: 'check checkout', environment: 'staging', focus: 'login', reportTo: 12 });
    });
    it('reads defaults from an old job with no target', () => {
        expect(reviewRequestOf(null)).toEqual({ mode: 'review', instruction: null, environment: null, focus: null, reportTo: null });
        expect(parseReviewTarget(null)).toBeNull();
    });
    it('reads the old boolean as a test run', () => {
        expect(reviewRequestOf({ type: 'release', tag: 'v1', request: { test: true, environment: null, focus: null, reportTo: null } }).mode).toBe('test');
    });
});

describe('the request text and the job title', () => {
    it('joins what was said with what to look at first', () => {
        expect(requestText('Why is login slow?', 'the token refresh')).toBe('Why is login slow?\n\nLook at this first: the token refresh');
        expect(requestText('  only this ', null)).toBe('only this');
        expect(requestText(undefined, ' focus ')).toBe('focus');
        expect(requestText('', '')).toBeNull();
    });
    it('titles a job by its mode and target, or by the words of a task', () => {
        expect(jobTitle('review', { type: 'pull_request', number: 4 }, null)).toBe('Review pull request #4');
        expect(jobTitle('test', { type: 'release', tag: 'v2' }, null)).toBe('Test release v2');
        expect(jobTitle('investigate', { type: 'task' }, 'Why do\n checkout requests time out?')).toBe('Investigate: Why do checkout requests time out?');
        expect(jobTitle('investigate', { type: 'task' }, 'x'.repeat(200)).length).toBeLessThan(100);
        expect(jobTitle('review', { type: 'task' }, '')).toBe('Review');
    });
});
