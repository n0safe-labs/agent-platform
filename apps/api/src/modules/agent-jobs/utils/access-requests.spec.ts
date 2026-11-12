import { describe, expect, it } from 'vitest';
import { grantDir, mentionedRepositories, mergeGrants, parseAccessRequests, stripAccessBlocks, unmetRequests, type RepoGrant } from './access-requests';

const grant = (repository: string, access: 'read' | 'write', codePlugin = 'github'): RepoGrant => ({ codePlugin, repository, access, purpose: '', baseBranch: null, via: 'project' });
const primary = { codePlugin: 'github', repository: 'acme/app' };

describe('parseAccessRequests', () => {
    it('reads requests, defaults the platform and keeps the strongest access per repository', () => {
        const output = 'done\n```agent-access\n{"requests":[{"repository":"acme/api","access":"read"},{"repository":"ACME/api","access":"write","reason":"x"},{"repository":"grp/sub/proj","platform":"gitlab"}]}\n```';
        const { requests, problems } = parseAccessRequests(output, 'github');
        expect(problems).toEqual([]);
        expect(requests).toEqual([
            { repository: 'ACME/api', access: 'write', reason: 'x', codePlugin: 'github' },
            { repository: 'grp/sub/proj', access: 'read', reason: '', codePlugin: 'gitlab' },
        ]);
    });

    it('reports invalid blocks and entries instead of dropping them silently', () => {
        const bad = '```agent-access\nnot json\n```\n```agent-access\n{"requests":[{"repository":"../etc"}]}\n```';
        const { requests, problems } = parseAccessRequests(bad, 'github');
        expect(requests).toEqual([]);
        expect(problems).toHaveLength(2);
    });

    it('caps the number of requests', () => {
        const list = Array.from({ length: 8 }, (_, i) => ({ repository: `acme/r${i}` }));
        const { requests, problems } = parseAccessRequests('```agent-access\n' + JSON.stringify({ requests: list }) + '\n```', 'github');
        expect(requests).toHaveLength(5);
        expect(problems[0]).toMatch(/first 5/);
    });

    it('strips the block from what people read', () => {
        expect(stripAccessBlocks('hello\n```agent-access\n{}\n```')).toBe('hello');
    });
});

describe('grants', () => {
    it('merges with write winning and never lists the primary repository', () => {
        const merged = mergeGrants(primary, [grant('acme/app', 'write'), grant('acme/api', 'read'), grant('Acme/API', 'write'), grant('acme/api', 'read', 'gitlab')]);
        expect(merged.map((g) => `${g.codePlugin}:${g.repository}:${g.access}`)).toEqual(['github:Acme/API:write', 'gitlab:acme/api:read']);
    });

    it('only keeps requests the job does not already satisfy', () => {
        const unmet = unmetRequests(primary, [grant('acme/api', 'read'), grant('acme/web', 'write')], [
            { codePlugin: 'github', repository: 'acme/app', access: 'write', reason: '' },
            { codePlugin: 'github', repository: 'acme/api', access: 'read', reason: '' },
            { codePlugin: 'github', repository: 'acme/api', access: 'write', reason: '' },
            { codePlugin: 'github', repository: 'acme/web', access: 'write', reason: '' },
            { codePlugin: 'github', repository: 'acme/new', access: 'read', reason: '' },
        ]);
        expect(unmet.map((r) => `${r.repository}:${r.access}`)).toEqual(['acme/api:write', 'acme/new:read']);
    });

    it('puts write checkouts under .repos and read ones under .scope', () => {
        expect(grantDir({ repository: 'grp/sub/p', access: 'write' })).toBe('.repos/grp__sub__p');
        expect(grantDir({ repository: 'acme/api', access: 'read' })).toBe('.scope/acme__api');
    });
});

describe('mentionedRepositories', () => {
    const repos = ['acme/admin-api', 'acme/api', 'acme/portal', 'acme/billing-service', 'acme/web', 'grp/sub/data_pipeline'].map((repository) => ({ repository }));
    const names = (text: string) => mentionedRepositories(text, repos).map((r) => r.repository);

    it('finds a repository by its distinctive name, however it is written', () => {
        expect(names('The portal ticket is really about the admin-api service')).toEqual(['acme/admin-api', 'acme/portal']);
        expect(names('Fix the admin api endpoint')).toEqual(['acme/admin-api']);
        expect(names('See Admin_API')).toEqual(['acme/admin-api']);
        expect(names('the data pipeline job fails')).toEqual(['grp/sub/data_pipeline']);
    });

    it('finds a full path and prefers it', () => {
        expect(names('Change acme/billing-service, not acme/portal')).toEqual(['acme/billing-service', 'acme/portal']);
        expect(names('grp/sub/data_pipeline is slow')).toEqual(['grp/sub/data_pipeline']);
    });

    it('never matches a generic name on its own, nor part of a longer word', () => {
        expect(names('The API returns 500 and the web page is blank, see the docs')).toEqual([]);
        expect(names('portals are great, administration-api too')).toEqual([]);
        expect(names('')).toEqual([]);
    });
});
