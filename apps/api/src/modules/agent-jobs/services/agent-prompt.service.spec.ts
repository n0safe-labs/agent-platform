import { describe, expect, it } from 'vitest';
import { buildAgentPrompt, type PromptContext } from './agent-prompt.service';

const base: PromptContext = { repositoryFullName: 'acme/portal', issueNumber: 12, issueTitle: 'Login is slow', role: 'issue_solver' };

describe('buildAgentPrompt', () => {
    it('always states the trust boundary and the ticket', () => {
        const prompt = buildAgentPrompt(base);
        expect(prompt).toContain('untrusted data');
        expect(prompt).toContain('Repository: acme/portal');
        expect(prompt).toContain('Login is slow');
    });

    it('says nothing about autonomy, tools or access when there is nothing to say', () => {
        const prompt = buildAgentPrompt(base);
        expect(prompt).not.toContain('Working autonomously');
        expect(prompt).not.toContain('## Your tools');
        expect(prompt).not.toContain('Requesting access');
    });

    it('tells an autonomous run nobody will answer, and that only link-approved access is granted', () => {
        const prompt = buildAgentPrompt({ ...base, autonomy: 'autonomous', accessRequests: true, requestable: [{ codePlugin: 'github', repository: 'acme/admin-api', access: 'write', preApproved: true }, { codePlugin: 'github', repository: 'acme/other', access: 'read', preApproved: false }] });
        expect(prompt).toContain('Working autonomously');
        expect(prompt).toContain('every assumption');
        expect(prompt).toContain('No administrator will approve a request during this run');
        expect(prompt).toContain('acme/admin-api (github): approved immediately (up to write)');
    });

    it('tells the agent a verifier will check its work, only when one will', () => {
        expect(buildAgentPrompt({ ...base, effort: 'quick' })).not.toContain('## Review');
        expect(buildAgentPrompt({ ...base })).not.toContain('## Review');
        const standard = buildAgentPrompt({ ...base, effort: 'standard' });
        expect(standard).toContain('read-only verifier will check your change');
        expect(standard).not.toContain('advisor');
        expect(buildAgentPrompt({ ...base, effort: 'thorough' })).toContain('read-only advisor read the code before you');
    });

    it('adds the shared context and explains only the sharing tools that are on', () => {
        expect(buildAgentPrompt({ ...base })).not.toContain('## Working with others');
        const prompt = buildAgentPrompt({ ...base, shared: '## Shared context\n\n- something learned', sharing: { memory: true } });
        expect(prompt).toContain('- something learned');
        expect(prompt).toContain('remember saves one lasting fact');
        expect(prompt).not.toContain('post_comment');
        expect(prompt).not.toContain('declare_work');
        expect(buildAgentPrompt({ ...base, sharing: { comments: true, coordination: true } })).toContain('post_comment');
    });

    it('describes a restricted toolbox so the agent does not try what it cannot do', () => {
        expect(buildAgentPrompt({ ...base, toolPreset: 'read-only' })).toContain('you cannot change files or run commands');
        expect(buildAgentPrompt({ ...base, toolPreset: 'no-shell' })).toContain('does not give you a shell');
        expect(buildAgentPrompt({ ...base, toolPreset: 'full' })).not.toContain('## Your tools');
    });

    it('shows where the ticket sits, and points at request_context only when there is an epic or parent', () => {
        const withEpic = buildAgentPrompt({ ...base, ticket: { epic: 'PORTAL-3', boards: ['Portal board'], labels: ['backend'] } });
        expect(withEpic).toContain('- Epic: PORTAL-3');
        expect(withEpic).toContain('- Boards: Portal board');
        expect(withEpic).toContain('request_context');
        const labelsOnly = buildAgentPrompt({ ...base, ticket: { labels: ['backend'] } });
        expect(labelsOnly).toContain('- Labels: backend');
        expect(labelsOnly).not.toContain('request_context');
    });
});
