import { describe, expect, it } from 'vitest';
import { parseReviewCommand } from './review-command';

const issue = { number: 7, kind: 'issue' as const };
const pr = { number: 9, kind: 'pull_request' as const };

describe('review commands', () => {
    it('reads a release review, with and without a base', () => {
        expect(parseReviewCommand('review release v1.4.0', issue)?.target).toEqual({ type: 'release', tag: 'v1.4.0' });
        expect(parseReviewCommand('Review release v1.4.0 since v1.3.2', issue)?.target).toEqual({ type: 'release', tag: 'v1.4.0', previousTag: 'v1.3.2' });
    });
    it('reads ranges and commit lists', () => {
        expect(parseReviewCommand('review range main..release/1.4', issue)?.target).toEqual({ type: 'range', base: 'main', head: 'release/1.4' });
        expect(parseReviewCommand('review commits abc1234, def5678', issue)?.target).toEqual({ type: 'commits', shas: ['abc1234', 'def5678'] });
    });
    it('reads a test run with an environment and a focus', () => {
        const command = parseReviewCommand('test on staging focus: the checkout flow', pr)!;
        expect(command).toMatchObject({ test: true, environment: 'staging', focus: 'the checkout flow', target: { type: 'pull_request', number: 9 } });
        expect(parseReviewCommand('test release v2 on preview-4', issue)).toMatchObject({ test: true, environment: 'preview-4', target: { type: 'release', tag: 'v2' } });
    });
    it('leaves a bare review, and anything else, to the existing behaviour', () => {
        expect(parseReviewCommand('review', pr)).toBeNull();
        expect(parseReviewCommand('please fix the login', issue)).toBeNull();
        expect(parseReviewCommand('review ticket', pr)).toBeNull();
        expect(parseReviewCommand('review release --upload-pack=x', issue)).toBeNull();
    });
});
