import { describe, expect, it, vi } from 'vitest';
import { JobCounters, runPlatformTool, type ToolJob, type ToolPorts } from './platform-mcp-tools';

const job: ToolJob = { id: 'job-1', role: 'issue_solver', sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', issueNumber: 7, targetType: 'issue' };
const notes = { id: 's1', name: 'Project notes', scope: 'github:acme/app', kind: 'text' };
const team = { id: 's2', name: 'Team knowledge', scope: 'global', kind: 'text' };

function ports(over: Partial<{ grants: Array<{ tool: string; target: string }>; write: ToolPorts['knowledge']['write'] }> = {}) {
    const calls = { performed: vi.fn(async () => undefined), usage: vi.fn(async () => undefined), create: vi.fn(async () => ({ number: 9, url: 'http://x/9' })), commentOwn: vi.fn(async () => true), commentOther: vi.fn(async () => undefined), write: vi.fn(over.write ?? (async () => ({ ok: true as const, id: 'd1', title: 'T', action: 'created' }))) };
    const counters = new JobCounters().forJob('job-1');
    const value: ToolPorts = {
        usage: calls.usage,
        performed: calls.performed,
        grants: async () => over.grants ?? [],
        counters,
        knowledge: { projectNotes: async () => notes, team: async () => team, list: async () => [], findSource: async (ref) => (ref === 'Runbooks' ? { id: 's3', name: 'Runbooks', scope: 'github:acme/app', kind: 'plugin' } : null), write: calls.write },
        memory: { search: async () => [], save: async () => ({ stored: true }) },
        environments: { list: async () => [], note: async () => ({ stored: true }) },
        tickets: {
            mayRead: async (_p, scope) => scope === 'acme/lib',
            mayWrite: async (_p, scope) => scope === 'acme/lib',
            get: async () => ({ title: 'A bug', body: 'text', labels: ['bug'] }),
            search: async () => [],
            create: calls.create,
            commentOwn: calls.commentOwn,
            commentOther: calls.commentOther,
        },
        links: { reachable: async () => [] },
    };
    return { value, calls };
}
const run = (name: string, args: Record<string, unknown>, p: ToolPorts, extra: { role?: string } = {}) => runPlatformTool(name, args, { role: extra.role ?? 'issue_solver', job: { ...job, role: extra.role ?? job.role }, ports: p });

describe('knowledge_write', () => {
    it('writes to the project notes by default without approval, and counts usage but not an action', async () => {
        const { value, calls } = ports();
        const out = await run('knowledge_write', { title: 'T', body: 'b', mode: 'create' }, value);
        expect(out).toMatchObject({ isError: false });
        expect(calls.write).toHaveBeenCalledWith(expect.objectContaining({ source: notes, mode: 'create' }));
        expect(calls.usage).toHaveBeenCalledWith('knowledge_write', expect.any(String));
        expect(calls.performed).not.toHaveBeenCalled();
    });
    it('needs approval for the team source, and tells the model what to do', async () => {
        const { value, calls } = ports();
        const out = await run('knowledge_write', { title: 'T', body: 'b', mode: 'create', source: 'team' }, value);
        expect(out).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(out?.content).toContain('request_capability');
        expect(out?.content).toContain('"knowledge_write"');
        expect(out?.content).toContain('"global"');
        expect(calls.write).not.toHaveBeenCalled();
    });
    it('writes to the team source with a matching grant, recording the action', async () => {
        const { value, calls } = ports({ grants: [{ tool: 'knowledge_write', target: 'global' }] });
        expect(await run('knowledge_write', { title: 'T', body: 'b', mode: 'create', source: 'team' }, value)).toMatchObject({ isError: false });
        expect(calls.performed).toHaveBeenCalledWith('knowledge_write', 'global', expect.any(String));
    });
    it('refuses sources that are not text, and invalid modes', async () => {
        const { value } = ports({ grants: [{ tool: 'knowledge_write', target: '*' }] });
        expect(await run('knowledge_write', { body: 'b', mode: 'create', title: 't', source: 'Runbooks' }, value)).toMatchObject({ isError: true });
        expect(await run('knowledge_write', { body: 'b', mode: 'nope' }, value)).toMatchObject({ isError: true });
    });
    it('stops after 10 successful writes per job and does not count refused ones', async () => {
        const { value } = ports();
        for (let i = 0; i < 10; i++) expect((await run('knowledge_write', { title: `T${i}`, body: 'b', mode: 'create' }, value))?.isError).toBe(false);
        expect(await run('knowledge_write', { title: 'x', body: 'b', mode: 'create' }, value)).toMatchObject({ isError: true });
        const refused = ports({ write: async () => ({ ok: false, reason: 'no' }) });
        for (let i = 0; i < 12; i++) await run('knowledge_write', { title: 'x', body: 'b', mode: 'create' }, refused.value);
        expect((await run('knowledge_write', { title: 'x', body: 'b', mode: 'create' }, refused.value))?.content).toContain('Not written: no');
    });
    it('lets an investigator write project notes but never shared knowledge', async () => {
        const own = ports();
        expect(await run('knowledge_write', { title: 'T', body: 'b', mode: 'create' }, own.value, { role: 'investigator' })).toMatchObject({ isError: false });
        expect(own.calls.write).toHaveBeenCalledWith(expect.objectContaining({ source: notes }));

        const shared = ports({ grants: [{ tool: 'knowledge_write', target: 'global' }] });
        const refused = await run('knowledge_write', { title: 'T', body: 'b', mode: 'create', source: 'team' }, shared.value, { role: 'investigator' });
        expect(refused).toMatchObject({ isError: true });
        expect(refused?.content).toContain('Project notes');
        expect(shared.calls.write).not.toHaveBeenCalled();
    });
    it('is not available to other read-only roles', async () => {
        const { value, calls } = ports();
        expect(await run('knowledge_write', { title: 'T', body: 'b', mode: 'create' }, value, { role: 'code_reviewer' })).toMatchObject({ isError: true });
        expect(calls.write).not.toHaveBeenCalled();
    });
});

describe('ticket tools', () => {
    it('ticket_create needs approval for the exact target and then succeeds', async () => {
        const first = ports();
        const out = await run('ticket_create', { title: 'T', body: 'B' }, first.value);
        expect(out).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(out?.content).toContain('"github:acme/app"');
        expect(first.calls.create).not.toHaveBeenCalled();

        const wrong = ports({ grants: [{ tool: 'ticket_create', target: 'github:acme/other' }] });
        expect((await run('ticket_create', { title: 'T', body: 'B' }, wrong.value))?.code).toBe('needs_approval');

        const granted = ports({ grants: [{ tool: 'ticket_create', target: 'github:acme/app' }] });
        const ok = await run('ticket_create', { title: 'T', body: 'B' }, granted.value);
        expect(ok).toMatchObject({ isError: false });
        expect(ok?.content).toContain('github:acme/app#9');
        expect(granted.calls.performed).toHaveBeenCalledWith('ticket_create', 'github:acme/app', expect.any(String));
    });
    it('ticket_create elsewhere also needs a platform link', async () => {
        const { value, calls } = ports({ grants: [{ tool: 'ticket_create', target: '*' }] });
        expect(await run('ticket_create', { title: 'T', body: 'B', scope: 'github:acme/secret' }, value)).toMatchObject({ isError: true });
        expect(calls.create).not.toHaveBeenCalled();
        expect(await run('ticket_create', { title: 'T', body: 'B', scope: 'github:acme/lib' }, value)).toMatchObject({ isError: false });
    });
    it('comments on the job\'s own ticket freely, capped at 5', async () => {
        const { value, calls } = ports();
        for (let i = 0; i < 5; i++) expect((await run('ticket_comment', { body: 'hi' }, value))?.isError).toBe(false);
        expect((await run('ticket_comment', { body: 'hi' }, value))?.isError).toBe(true);
        expect(calls.commentOwn).toHaveBeenCalledTimes(5);
        expect(calls.performed).not.toHaveBeenCalled();
    });
    it('treats the same ticket named by ref as own, and another ticket as sensitive', async () => {
        const { value, calls } = ports();
        expect((await run('ticket_comment', { body: 'hi', ref: 'acme/app#7' }, value))?.isError).toBe(false);
        const other = await run('ticket_comment', { body: 'hi', ref: 'acme/app#8' }, value);
        expect(other).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(calls.commentOther).not.toHaveBeenCalled();
        const granted = ports({ grants: [{ tool: 'ticket_comment', target: 'github:acme/app#8' }] });
        expect((await run('ticket_comment', { body: 'hi', ref: 'acme/app#8' }, granted.value))?.isError).toBe(false);
        expect(granted.calls.commentOther).toHaveBeenCalled();
    });
    it('reads other projects only through a link', async () => {
        const { value } = ports();
        expect((await run('ticket_get', { ref: 'acme/app#3' }, value))?.content).toContain('A bug');
        expect((await run('ticket_get', { ref: 'acme/lib#3' }, value))?.isError).toBe(false);
        expect((await run('ticket_get', { ref: 'acme/hidden#3' }, value))?.isError).toBe(true);
        expect((await run('ticket_get', { ref: 'nonsense' }, value))?.isError).toBe(true);
    });
});

describe('memory and environments', () => {
    it('saves a memory and an environment note, capping environments at 5', async () => {
        const { value } = ports();
        expect((await run('memory_save', { kind: 'pitfall', title: 'T', body: 'B' }, value))?.isError).toBe(false);
        expect((await run('memory_save', { title: '', body: '' }, value))?.isError).toBe(true);
        for (let i = 0; i < 5; i++) expect((await run('environment_note', { name: `env${i}`, baseUrl: 'https://x.example.com' }, value))?.isError).toBe(false);
        expect((await run('environment_note', { name: 'env9', baseUrl: 'https://x.example.com' }, value))?.isError).toBe(true);
        expect((await run('environment_note', { name: 'bad', baseUrl: 'ftp://x' }, value))?.isError).toBe(true);
    });
    it('returns null for names it does not own', async () => {
        expect(await run('something_else', {}, ports().value)).toBeNull();
    });
});
