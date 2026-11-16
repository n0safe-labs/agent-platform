import { describe, expect, it } from 'vitest';
import { buildLinkGraph, linkGlob } from '@agent-platform/plugin-sdk';

const platforms = [
    { id: 'jira', name: 'Jira', provides: ['work-source'], enabled: true },
    { id: 'github', name: 'GitHub', provides: ['work-source', 'code-host'], enabled: true },
    { id: 'gitlab', name: 'GitLab', provides: ['code-host'], enabled: false },
];
const projects = [{ platform: 'jira', scope: 'PROJ', label: 'Portal' }];
const repositories = [
    { platform: 'github', fullName: 'acme/app' },
    { platform: 'gitlab', fullName: 'acme/old' },
];

describe('link graph', () => {
    it('draws platform, project and repository nodes and one edge per matching target', () => {
        const graph = buildLinkGraph({
            platforms,
            projects,
            repositories,
            links: [{ id: 'l1', name: 'Jira to code', enabled: true, sourcePlugin: 'jira', sourcePattern: 'PROJ', targetPlugin: 'github', targetPattern: 'acme/*', capabilities: ['code-read'] }],
        });
        expect(graph.nodes.map((node) => node.id)).toEqual(expect.arrayContaining(['platform:jira', 'project:jira:PROJ', 'repository:github:acme/app']));
        expect(graph.edges).toEqual([expect.objectContaining({ from: 'platform:jira', to: 'repository:github:acme/app', capabilities: ['code-read'] })]);
        expect(graph.warnings).toEqual([]);
    });

    it('warns about a missing platform, a capability it cannot serve and patterns that match nothing', () => {
        const graph = buildLinkGraph({
            platforms,
            projects,
            repositories,
            links: [
                { id: 'gone', enabled: true, sourcePlugin: 'jira', sourcePattern: null, targetPlugin: 'bitbucket', targetPattern: '*', capabilities: ['code-read'] },
                { id: 'wrong', enabled: true, sourcePlugin: 'jira', sourcePattern: null, targetPlugin: 'jira', targetPattern: '*', capabilities: ['code-read'] },
                { id: 'empty', enabled: true, sourcePlugin: 'jira', sourcePattern: 'OTHER', targetPlugin: 'github', targetPattern: 'nobody/*', capabilities: ['code-read'] },
            ],
        });
        const messages = graph.warnings.map((warning) => warning.message).join('\n');
        expect(messages).toContain('“bitbucket” is not installed');
        expect(messages).toContain('does not host code');
        expect(messages).toContain('matches no repository');
        expect(messages).toContain('matches no project');
        // A broken link still does not invent an edge.
        expect(graph.edges.some((edge) => edge.id.startsWith('link:gone'))).toBe(false);
    });

    it('links a wildcard source from an "Any source" node and marks disabled targets', () => {
        const graph = buildLinkGraph({
            platforms,
            projects,
            repositories,
            links: [{ id: 'any', enabled: true, sourcePlugin: null, sourcePattern: null, targetPlugin: 'gitlab', targetPattern: 'acme/old', capabilities: ['code-read'] }],
        });
        expect(graph.edges[0]).toMatchObject({ from: 'any', to: 'repository:gitlab:acme/old', enabled: false });
        expect(graph.warnings.some((warning) => warning.message.includes('turned off'))).toBe(true);
        expect(linkGlob('acme/*', 'acme/app')).toBe(true);
        expect(linkGlob('acme/*', 'other/app')).toBe(false);
    });
});
