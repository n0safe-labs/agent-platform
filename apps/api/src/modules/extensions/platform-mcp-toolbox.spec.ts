import { describe, expect, it } from 'vitest';
import { describeToolbox, followUpOf, toolboxFor } from './platform-mcp-toolbox';

const names = (ctx: Parameters<typeof toolboxFor>[0]) => toolboxFor(ctx).map((tool) => tool.name);

describe('toolbox', () => {
    it('gives a solver every tool', () => {
        expect(names({ role: 'issue_solver' })).toEqual(expect.arrayContaining(['knowledge_list', 'knowledge_write', 'memory_search', 'memory_save', 'environments_list', 'environment_note', 'tickets_search', 'ticket_get', 'ticket_comment', 'ticket_create', 'links_list']));
    });
    it('gives read-only roles no tool that writes, except knowledge notes for investigators and triage', () => {
        for (const role of ['code_reviewer', 'qa_tester']) {
            const offered = names({ role });
            expect(offered).not.toContain('knowledge_write');
            expect(offered).not.toContain('ticket_create');
            expect(offered).not.toContain('ticket_comment');
            expect(offered).toContain('ticket_get');
        }
        for (const role of ['investigator', 'issue_triage']) {
            const offered = names({ role });
            expect(offered).toContain('knowledge_write');
            expect(offered).not.toContain('ticket_create');
            expect(offered).not.toContain('ticket_comment');
            expect(offered).toContain('memory_search');
        }
    });
    it('drops ticket tools without a work source and the comment tool when follow-ups are muted', () => {
        const noTickets = names({ role: 'issue_solver', tickets: false });
        expect(noTickets.some((name) => name.startsWith('ticket'))).toBe(false);
        expect(noTickets).toContain('knowledge_write');
        const muted = names({ role: 'issue_solver', followUp: 'off' });
        expect(muted).not.toContain('ticket_comment');
        expect(muted).toContain('ticket_create');
    });
    it('describes every tool, and says which need approval', () => {
        for (const tool of toolboxFor({ role: 'issue_solver' })) expect(tool.description.length).toBeGreaterThan(40);
        const create = toolboxFor({ role: 'issue_solver' }).find((tool) => tool.name === 'ticket_create');
        expect(create?.description).toContain('request_capability');
    });
    it('summarises the toolbox for the prompt', () => {
        const text = describeToolbox({ role: 'issue_solver' });
        expect(text).toContain('Project notes');
        expect(text).toContain('needs_approval');
        expect(text).toContain('`ticket_create`');
        const readOnly = describeToolbox({ role: 'investigator' });
        expect(readOnly).toContain('read-only');
        expect(readOnly).toContain('knowledge_write');
        expect(readOnly).toContain('Project notes');
        expect(describeToolbox({ role: 'code_reviewer' })).not.toContain('knowledge_write');
    });
    it('reads the follow-up level of a job', () => {
        expect(followUpOf({ policySnapshot: { followUp: 'off' } })).toBe('off');
        expect(followUpOf({ policySnapshot: { followUp: 'weird' } })).toBe('status');
        expect(followUpOf({})).toBe('status');
    });
});
