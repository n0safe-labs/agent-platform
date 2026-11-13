import { describe, expect, it } from 'vitest';
import { platformForHost, resolveTargetUrl, splitRepositoryRef, webBasesOf } from './target-url';

const ok = (url: string) => {
    const result = resolveTargetUrl(url);
    if (!result.ok) throw new Error(result.message);
    return result;
};

describe('GitHub-style links', () => {
    it('reads pull requests and issues, ignoring tabs and fragments', () => {
        const pr = ok('https://github.com/acme/api/pull/42/files#diff-1');
        expect(pr).toMatchObject({ host: 'github.com', flavor: 'github', repository: 'acme/api', target: { type: 'pull_request', number: 42 } });
        expect(ok('https://github.com/acme/api/issues/7').target).toEqual({ type: 'ticket', number: 7 });
    });
    it('reads commits, also inside a pull request', () => {
        expect(ok('https://github.com/acme/api/commit/ABCDEF1234').target).toEqual({ type: 'commits', shas: ['abcdef1234'] });
        expect(ok('https://github.com/acme/api/pull/3/commits/abcdef1').target).toEqual({ type: 'commits', shas: ['abcdef1'] });
    });
    it('reads releases, with tags that contain slashes', () => {
        expect(ok('https://github.com/acme/api/releases/tag/v1.4.0').target).toEqual({ type: 'release', tag: 'v1.4.0' });
        expect(ok('https://github.com/acme/api/releases/tag/web/v2').target).toEqual({ type: 'release', tag: 'web/v2' });
        expect(resolveTargetUrl('https://github.com/acme/api/releases').ok).toBe(false);
    });
    it('reads compare links with two or three dots', () => {
        expect(ok('https://github.com/acme/api/compare/v1.3...v1.4').target).toEqual({ type: 'range', base: 'v1.3', head: 'v1.4' });
        expect(ok('https://github.com/acme/api/compare/main...feature/login').target).toEqual({ type: 'range', base: 'main', head: 'feature/login' });
        expect(resolveTargetUrl('https://github.com/acme/api/compare/main').ok).toBe(false);
        expect(resolveTargetUrl('https://github.com/acme/api/compare/main...fork:branch').ok).toBe(false);
    });
    it('reads trees and blobs as a repository, with the path', () => {
        expect(ok('https://github.com/acme/api/tree/release-1/src/auth').target).toEqual({ type: 'repository', ref: 'release-1', paths: ['src/auth'] });
        expect(ok('https://github.com/acme/api/blob/main/README.md').target).toEqual({ type: 'repository', ref: 'main', paths: ['README.md'] });
    });
    it('works on any host with the same shape (Gitea, Enterprise)', () => {
        expect(ok('https://git.example.org:3000/team/app/pulls/9')).toMatchObject({ host: 'git.example.org:3000', repository: 'team/app', target: { type: 'pull_request', number: 9 } });
    });
});

describe('GitLab-style links', () => {
    it('reads merge requests, issues and commits in nested groups', () => {
        const mr = ok('https://gitlab.com/acme/platform/web/-/merge_requests/12/diffs');
        expect(mr).toMatchObject({ flavor: 'gitlab', repository: 'acme/platform/web', target: { type: 'pull_request', number: 12 } });
        expect(ok('https://gitlab.example.com/acme/web/-/issues/5').target).toEqual({ type: 'ticket', number: 5 });
        expect(ok('https://gitlab.com/acme/web/-/commit/1234abcd').target).toEqual({ type: 'commits', shas: ['1234abcd'] });
    });
    it('reads releases, compare and tree pages', () => {
        expect(ok('https://gitlab.com/acme/web/-/releases/v3.0').target).toEqual({ type: 'release', tag: 'v3.0' });
        expect(ok('https://gitlab.com/acme/web/-/compare/v2...v3').target).toEqual({ type: 'range', base: 'v2', head: 'v3' });
        expect(ok('https://gitlab.com/acme/web/-/tree/main/app').target).toEqual({ type: 'repository', ref: 'main', paths: ['app'] });
    });
});

describe('what cannot be understood', () => {
    it('refuses with a message naming what was understood', () => {
        const unknown = resolveTargetUrl('https://github.com/acme/api/actions/runs/1');
        expect(unknown).toMatchObject({ ok: false, host: 'github.com' });
        const noNumber = resolveTargetUrl('https://github.com/acme/api/pull/new');
        expect(noNumber.ok === false && noNumber.message).toContain('acme/api');
        expect(resolveTargetUrl('https://github.com/acme').ok).toBe(false);
        expect(resolveTargetUrl('ftp://github.com/acme/api/pull/1').ok).toBe(false);
        expect(resolveTargetUrl('nonsense').ok).toBe(false);
        expect(resolveTargetUrl('https://github.com/acme/api/commit/not-a-sha').ok).toBe(false);
    });
    it('refuses refs that could act as git options', () => {
        expect(resolveTargetUrl('https://github.com/acme/api/compare/--upload-pack=x...main').ok).toBe(false);
    });
});

describe('platformForHost', () => {
    const platforms = [
        { id: 'github', webBases: ['https://github.com'] },
        { id: 'gitlab', webBases: ['https://gitlab.example.com/'] },
        { id: 'jira', webBases: ['https://acme.atlassian.net'] },
    ];
    it('matches host and port exactly', () => {
        expect(platformForHost('github.com', platforms)).toBe('github');
        expect(platformForHost('GITLAB.example.com', platforms)).toBe('gitlab');
        expect(platformForHost('gitlab.example.com:8443', platforms)).toBeNull();
        expect(platformForHost('bitbucket.org', platforms)).toBeNull();
    });
    it('refuses an ambiguous host', () => {
        expect(platformForHost('x.test', [{ id: 'a', webBases: ['https://x.test'] }, { id: 'b', webBases: ['https://x.test'] }])).toBeNull();
    });
});

describe('splitRepositoryRef', () => {
    it('reads a plain or prefixed repository', () => {
        expect(splitRepositoryRef('acme/api', ['github'])).toEqual({ codePlugin: null, repository: 'acme/api' });
        expect(splitRepositoryRef('gitlab:acme/group/api', ['github', 'gitlab'])).toEqual({ codePlugin: 'gitlab', repository: 'acme/group/api' });
        expect(splitRepositoryRef('acme/api.git', [])?.repository).toBe('acme/api');
    });
    it('does not take an unknown prefix or a url for a repository', () => {
        expect(splitRepositoryRef('nope:acme/api', ['github'])).toBeNull();
        expect(splitRepositoryRef('https://github.com/acme/api', ['github'])).toBeNull();
        expect(splitRepositoryRef('justaname', [])).toBeNull();
    });
});

describe('webBasesOf', () => {
    it('reads the addresses the operator configured', () => {
        expect(webBasesOf('gitlab', { baseUrl: 'https://gitlab.example.com/', token: 'x' })).toEqual(['https://gitlab.example.com']);
        expect(webBasesOf('jira', { siteUrl: 'acme.atlassian.net', email: 'a@b.c' })).toEqual(['https://acme.atlassian.net']);
    });
    it('falls back to the public address of a well-known platform only when nothing is configured', () => {
        expect(webBasesOf('github', {})).toEqual(['https://github.com']);
        expect(webBasesOf('gitlab', { baseUrl: 'https://gl.internal' })).toEqual(['https://gl.internal']);
        expect(webBasesOf('custom', {})).toEqual([]);
        expect(webBasesOf('custom', { baseUrl: 'not a url at all' })).toEqual([]);
    });
});
