import { describe, expect, it, vi } from 'vitest';
import { JobCounters, runPlatformTool, type OpsJob, type OpsJobDetail, type OpsPorts, type ToolJob, type ToolPorts } from './platform-mcp-tools';
import { OPERATIONS_TOOLS, PLATFORM_TOOLS, describeCapabilities, describeToolbox, toolInstruction, toolboxFor } from './platform-mcp-toolbox';

const job: ToolJob = { id: 'job-1', role: 'issue_solver', sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', issueNumber: 7 };

const opsJob = (over: Partial<OpsJobDetail> = {}): OpsJobDetail => ({
    id: 'job-2',
    state: 'RUNNING',
    role: 'issue_solver',
    project: 'github:acme/app',
    parentJobId: null,
    createdAt: new Date().toISOString(),
    title: 'Fix the flaky test',
    repositoryFullName: 'acme/app',
    issueNumber: 12,
    paused: false,
    priority: 0,
    failure: null,
    summary: null,
    branch: null,
    pullRequest: null,
    ...over,
});
const row = (value: OpsJobDetail): OpsJob => ({ id: value.id, state: value.state, role: value.role, project: value.project, parentJobId: value.parentJobId, createdAt: value.createdAt, title: value.title });

function fixture(over: { grants?: Array<{ tool: string; target: string }>; jobs?: Partial<NonNullable<OpsPorts['jobs']>>; workflows?: Partial<NonNullable<OpsPorts['workflows']>> } = {}) {
    const calls = {
        usage: vi.fn(async () => undefined),
        performed: vi.fn(async () => undefined),
        cancel: vi.fn(async () => undefined),
        retry: vi.fn(async () => ({ id: 'job-9', created: true })),
        steer: vi.fn(async () => undefined),
        start: vi.fn(async () => ({ id: 'run-1', name: 'Release', status: 'running' })),
        decide: vi.fn(async () => ({ id: 'run-1', status: 'running' })),
    };
    const jobs: NonNullable<OpsPorts['jobs']> = {
        list: async () => [row(opsJob())],
        get: async (id) => (id === 'job-1' ? opsJob({ id: 'job-1' }) : opsJob({ id })),
        children: async () => [row(opsJob({ id: 'job-3', parentJobId: 'job-1' }))],
        retry: calls.retry,
        cancel: calls.cancel,
        pause: async () => undefined,
        resume: async () => undefined,
        steer: calls.steer,
        priority: async () => undefined,
        ...over.jobs,
    };
    const ops: OpsPorts = {
        jobs,
        workflows: {
            definitions: async () => [{ key: 'release', version: 2, name: 'Release' }],
            runs: async () => [],
            run: async () => null,
            start: calls.start,
            tick: async (id) => ({ id, status: 'running' }),
            decide: calls.decide,
            ...over.workflows,
        },
        schedules: {
            list: async () => [{ id: 'sch-1', name: 'Nightly review', cron: '0 2 * * *', mode: 'review', enabled: true, nextRunAt: null, lastStatus: null }],
            run: async () => ({ status: 'started', jobId: 'job-5', message: 'Job started' }),
        },
        playbooks: {
            list: async () => [
                { id: 'pb-1', slug: 'onboard-repository', name: 'Onboard a repository', mode: 'investigate', description: 'Learn a repository', enabled: true },
                { id: 'pb-2', slug: 'security-review', name: 'Security review', mode: 'review', description: 'Review a PR', enabled: true },
            ],
            run: async (id, variables) => ({ jobId: id === 'pb-1' ? 'job-learn' : 'job-review', created: true }),
        },
        delivery: null,
    };
    const value: ToolPorts = {
        usage: calls.usage,
        performed: calls.performed,
        grants: async () => over.grants ?? [],
        counters: new JobCounters().forJob('job-1'),
        knowledge: { projectNotes: async () => ({ id: 's', name: 'Project notes', scope: 'github:acme/app', kind: 'text' }), team: async () => ({ id: 'g', name: 'Team knowledge', scope: 'global', kind: 'text' }), list: async () => [], findSource: async () => null, write: async () => ({ ok: true, id: 'x', title: 't', action: 'created' }) },
        memory: { search: async () => [], save: async () => ({ stored: true }) },
        environments: { list: async () => [], note: async () => ({ stored: true }) },
        tickets: { mayRead: async () => false, mayWrite: async () => false, get: async () => null, search: async () => [], create: async () => ({ number: 1, url: 'u' }), commentOwn: async () => true, commentOther: async () => undefined },
        links: { reachable: async () => [] },
        ops,
    };
    return { value, calls, ops };
}

const run = (name: string, args: Record<string, unknown>, ports: ToolPorts, role = 'issue_solver') =>
    runPlatformTool(name, args, { role, job: { ...job, role }, ports });

describe('operations toolbox', () => {
    it('offers every operation tool to a solver, and only the reads to a read-only role', () => {
        const solver = toolboxFor({ role: 'issue_solver' }).map((tool) => tool.name);
        expect(solver).toEqual(expect.arrayContaining([...OPERATIONS_TOOLS]));
        const reviewer = toolboxFor({ role: 'code_reviewer' }).map((tool) => tool.name);
        for (const name of ['jobs_list', 'job_get', 'job_children', 'workflows_list', 'workflow_get', 'schedules_list', 'delivery_status', 'capabilities_list']) expect(reviewer).toContain(name);
        for (const name of ['job_cancel', 'job_steer', 'job_retry', 'workflow_start', 'workflow_decide', 'schedule_run', 'security_fix_create']) expect(reviewer).not.toContain(name);
    });

    it('names only real tools, each with a one-line instruction', () => {
        const known = new Set(PLATFORM_TOOLS.map((tool) => tool.name));
        for (const name of OPERATIONS_TOOLS) expect(known.has(name)).toBe(true);
        for (const spec of PLATFORM_TOOLS.filter((tool) => OPERATIONS_TOOLS.includes(tool.name))) {
            expect(spec.description.length).toBeGreaterThan(40);
            expect(toolInstruction(spec)).not.toBe('');
        }
        expect(toolInstruction(PLATFORM_TOOLS.find((tool) => tool.name === 'job_cancel')!)).toContain('Cancel');
    });
});

describe('job tools authorization', () => {
    it('reads a job in the project and shows its state, failure and summary', async () => {
        const { value } = fixture({ jobs: { get: async () => opsJob({ id: 'job-2', state: 'FAILED', failure: 'tests failed', summary: 'Changed two files' }) } });
        const out = await run('job_get', { job: 'job-2' }, value);
        expect(out?.isError).toBe(false);
        expect(out?.content).toContain('failed');
        expect(out?.content).toContain('tests failed');
        expect(out?.content).toContain('Changed two files');
    });

    it('refuses a job outside its project even with an approval grant', async () => {
        const { value, calls } = fixture({ grants: [{ tool: 'job_cancel', target: '*' }], jobs: { get: async (id) => opsJob({ id, project: 'github:acme/other' }) } });
        const out = await run('job_cancel', { job: 'job-2' }, value);
        expect(out?.isError).toBe(true);
        expect(out?.content).toContain('outside this project');
        expect(calls.cancel).not.toHaveBeenCalled();
    });

    it('allows a job in its own subtree, walking up the parent chain', async () => {
        const { value, calls } = fixture({
            grants: [{ tool: 'job_cancel', target: 'job-2' }],
            jobs: {
                get: async (id) =>
                    id === 'job-2'
                        ? opsJob({ id: 'job-2', project: 'github:acme/other', parentJobId: 'child-1' })
                        : opsJob({ id: 'child-1', project: 'github:acme/other', parentJobId: 'job-1' }),
            },
        });
        const out = await run('job_cancel', { job: 'job-2', reason: 'wrong fix' }, value);
        expect(out?.isError).toBe(false);
        expect(calls.cancel).toHaveBeenCalledWith('job-2', 'wrong fix');
        expect(calls.performed).toHaveBeenCalledWith('job_cancel', 'job-2', expect.any(String));
    });

    it('stops at a cycle in the parent chain instead of looping', async () => {
        const { value, calls } = fixture({ jobs: { get: async (id) => opsJob({ id, project: 'github:acme/other', parentJobId: id === 'job-2' ? 'job-3' : 'job-2' }) } });
        const out = await run('job_pause', { job: 'job-2' }, value);
        expect(out?.isError).toBe(true);
        expect(calls.cancel).not.toHaveBeenCalled();
    });
});

describe('job tools behavior', () => {
    it('cancel and steer need approval and name the target', async () => {
        const { value, calls } = fixture();
        const cancelled = await run('job_cancel', { job: 'job-2' }, value);
        expect(cancelled).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(cancelled?.content).toContain('"job_cancel"');
        expect(cancelled?.content).toContain('"job-2"');
        expect(calls.cancel).not.toHaveBeenCalled();

        const steered = await run('job_steer', { job: 'job-2', text: 'use the other branch' }, value);
        expect(steered).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(calls.steer).not.toHaveBeenCalled();
    });

    it('retries without approval and reports the new run', async () => {
        const { value, calls } = fixture();
        const out = await run('job_retry', { job: 'job-2', note: 'try the simpler fix' }, value);
        expect(out?.content).toContain('job-9');
        expect(calls.retry).toHaveBeenCalledWith('job-2', 'try the simpler fix');
    });

    it('lists jobs with state, role and age, and children of this job by default', async () => {
        const { value } = fixture();
        const listed = await run('jobs_list', { state: 'failed' }, value);
        expect(listed?.content).toContain('job-2');
        expect(listed?.isError).toBe(false);
        const children = await run('job_children', {}, value);
        expect(children?.content).toContain('job-3');
    });

    it('answers that the tools are unavailable when the modules are absent', async () => {
        const { value } = fixture();
        value.ops = {};
        expect((await run('jobs_list', {}, value))?.content).toContain('not available');
        expect((await run('workflows_list', {}, value))?.content).toContain('not available');
        expect((await run('schedules_list', {}, value))?.content).toContain('not available');
        expect((await run('delivery_status', {}, value))?.content).toContain('not available');
    });
});

describe('playbook tools', () => {
    it('lists playbooks and runs onboarding against this repository', async () => {
        const { value } = fixture();
        expect((await run('playbooks_list', {}, value))?.content).toContain('onboard-repository');
        const out = await run('learn_repository', {}, value);
        expect(out).toMatchObject({ isError: false });
        expect(out?.content).toContain('job-learn');
    });

    it('refuses a playbook aimed at another repository', async () => {
        const { value } = fixture();
        const out = await run('playbook_run', { playbook: 'pb-1', variables: { repository: 'acme/other' } }, value);
        expect(out).toMatchObject({ isError: true });
        expect(out?.content).toContain('outside this job');
    });
});

describe('workflow and schedule tools', () => {
    it('starts a workflow in this project and reports the run', async () => {
        const { value, calls } = fixture();
        const out = await run('workflow_start', { key: 'release' }, value);
        expect(out?.content).toContain('run-1');
        expect(calls.start).toHaveBeenCalledWith({ key: 'release' });
    });

    it('needs approval to decide an approval gate', async () => {
        const { value, calls } = fixture();
        const out = await run('workflow_decide', { run: 'run-1', step: 'publish', decision: 'approve' }, value);
        expect(out).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(out?.content).toContain('"workflow_decide"');
        expect(calls.decide).not.toHaveBeenCalled();

        const granted = fixture({ grants: [{ tool: 'workflow_decide', target: 'run-1' }] });
        expect((await run('workflow_decide', { run: 'run-1', step: 'publish', decision: 'approve' }, granted.value))?.isError).toBe(false);
        expect(granted.calls.decide).toHaveBeenCalledWith('run-1', 'publish', 'approve', undefined);
    });

    it('lists schedules and refuses a schedule id it does not know', async () => {
        const { value } = fixture();
        expect((await run('schedules_list', {}, value))?.content).toContain('Nightly review');
        expect((await run('schedule_run', { schedule: 'sch-1' }, value))?.content).toContain('job-5');
        expect((await run('schedule_run', { schedule: 'sch-elsewhere' }, value))?.isError).toBe(true);
    });
});

describe('capabilities_list', () => {
    it('returns the exact tools of this job with one line each', async () => {
        const { value } = fixture();
        const out = await run('capabilities_list', {}, value);
        const text = out?.content ?? '';
        expect(text).toContain('capabilities_list');
        expect(text).toContain('job_cancel');
        expect(text).toContain('`jobs_list`:');
        expect(text).toContain('request_capability');
        expect(text).toContain('dashboard');
    });

    it('describes only what a read-only role may use', () => {
        const text = describeCapabilities({ role: 'code_reviewer' });
        expect(text).toContain('jobs_list');
        expect(text).not.toContain('`job_cancel`');
        expect(text).toContain('read-only');
    });

    it('adds the operations section to the prompt', () => {
        const text = describeToolbox({ role: 'issue_solver' });
        expect(text).toContain('You can operate this platform');
        expect(text).toContain('`workflow_start`');
        expect(describeToolbox({ role: 'investigator' })).toContain('You can operate this platform');
    });
});
