import { describe, expect, it, vi } from 'vitest';
import { JobCounters, runPlatformTool, type OpsPorts, type ToolJob, type ToolPorts } from '@/modules/extensions/platform-mcp-tools';
import { toolboxFor } from '@/modules/extensions/platform-mcp-toolbox';

const job: ToolJob = { id: 'job-1', role: 'issue_solver', sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', issueNumber: 7 };

function fixture(grants: Array<{ tool: string; target: string }> = []) {
    const run = vi.fn(async () => ({ jobId: 'job-act', jobIds: ['job-act'], created: true }));
    const actions: NonNullable<OpsPorts['actions']> = {
        list: async () => [
            { id: 'learn_repository', label: 'Learn repository', description: 'Learn it', requiresApproval: true, availability: 'available', why: null },
            { id: 'review_pull_request', label: 'Review pull request', description: 'Review it', requiresApproval: false, availability: 'unavailable', why: 'Give a pull request in variables.pullRequest' },
        ],
        run,
    };
    const ops: OpsPorts = { actions };
    const value: ToolPorts = {
        usage: vi.fn(async () => undefined),
        performed: vi.fn(async () => undefined),
        grants: async () => grants,
        counters: new JobCounters().forJob(job.id),
        knowledge: { projectNotes: async () => ({ id: 's', name: 'Project notes', scope: 'github:acme/app', kind: 'text' }), team: async () => ({ id: 'g', name: 'Team knowledge', scope: 'global', kind: 'text' }), list: async () => [], findSource: async () => null, write: async () => ({ ok: true, id: 'x', title: 't', action: 'created' }) },
        memory: { search: async () => [], save: async () => ({ stored: true }) },
        environments: { list: async () => [], note: async () => ({ stored: true }) },
        tickets: { mayRead: async () => false, mayWrite: async () => false, get: async () => null, search: async () => [], create: async () => ({ number: 1, url: 'u' }), commentOwn: async () => true, commentOther: async () => undefined },
        links: { reachable: async () => [] },
        ops,
    };
    return { value, run };
}

const call = (name: string, args: Record<string, unknown>, ports: ToolPorts) => runPlatformTool(name, args, { role: 'issue_solver', job, ports });

describe('action tools', () => {
    it('lists only the scoped registry, with why an action is unavailable', async () => {
        const { value } = fixture();
        const out = await call('actions_list', {}, value);
        expect(out?.isError).toBe(false);
        expect(out?.content).toContain('learn_repository');
        expect(out?.content).toContain('review_pull_request');
        expect(out?.content).toContain('Give a pull request');
    });

    it('needs approval to run a write-ish action', async () => {
        const { value, run } = fixture();
        const out = await call('action_run', { action: 'learn_repository' }, value);
        expect(out).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(out?.content).toContain('"action_run"');
        expect(out?.content).toContain('"learn_repository"');
        expect(run).not.toHaveBeenCalled();
    });

    it('runs it on a grant and reports the jobs', async () => {
        const { value, run } = fixture([{ tool: 'action_run', target: 'learn_repository' }]);
        const out = await call('action_run', { action: 'learn_repository', variables: { notes: 'releases' } }, value);
        expect(out).toMatchObject({ isError: false });
        expect(out?.content).toContain('job-act');
        expect(run).toHaveBeenCalledWith('learn_repository', { notes: 'releases' });
    });

    it('refuses an unavailable action with its reason', async () => {
        const { value, run } = fixture([{ tool: 'action_run', target: 'review_pull_request' }]);
        const out = await call('action_run', { action: 'review_pull_request' }, value);
        expect(out).toMatchObject({ isError: true });
        expect(out?.content).toContain('not available');
        expect(run).not.toHaveBeenCalled();
    });

    it('is a write tool, so a read-only role is not offered it', () => {
        const names = toolboxFor({ role: 'code_reviewer' }).map((tool) => tool.name);
        expect(names).toContain('actions_list');
        expect(names).not.toContain('action_run');
    });
});
