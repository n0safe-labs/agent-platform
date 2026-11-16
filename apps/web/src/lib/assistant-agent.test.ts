import { describe, expect, it } from 'vitest';
import { MAX_AGENT_INSTRUCTION, MAX_AGENT_TEXT, INLINE_AGENT_FINISHED_MS, agentActivity, agentBoardColumns, agentCounts, agentGroup, agentPlace, agentStateLabel, agentSummaryExcerpt, agentTiming, agentTone, groupAgents, hasLiveAgents, inlineAgentCards, sortAgents, validateAgentStart, validateAgentText, type SubAgent } from './assistant-agent';

const now = new Date(2026, 0, 10, 12, 0, 0).getTime();
const at = (minute: number) => new Date(now - minute * 60_000).toISOString();

const agent = (overrides: Partial<SubAgent> & Pick<SubAgent, 'jobId' | 'state'>): SubAgent => ({
    title: overrides.jobId,
    role: 'issue_solver',
    repository: null,
    project: null,
    createdAt: at(30),
    updatedAt: at(1),
    href: `/jobs/${overrides.jobId}`,
    lastActivity: null,
    question: null,
    summary: null,
    usage: null,
    ...overrides,
});

describe('agent grouping and sorting', () => {
    const running = agent({ jobId: 'running', state: 'RUNNING', updatedAt: at(2) });
    const queued = agent({ jobId: 'queued', state: 'QUEUED', updatedAt: at(5) });
    const blocked = agent({ jobId: 'blocked', state: 'WAITING_FOR_INPUT', question: 'Which branch?', updatedAt: at(9) });
    const doneOld = agent({ jobId: 'done-old', state: 'SUCCEEDED', updatedAt: at(30) });
    const doneNew = agent({ jobId: 'done-new', state: 'FAILED', updatedAt: at(4) });

    it('puts blocked work first, then running work, then terminal work', () => {
        expect(sortAgents([doneNew, running, doneOld, blocked, queued]).map((entry) => entry.jobId)).toEqual(['blocked', 'running', 'queued', 'done-new', 'done-old']);
        expect(agentGroup(blocked)).toBe('waiting');
        expect(agentGroup(running)).toBe('active');
        expect(agentGroup(doneNew)).toBe('done');
    });

    it('treats a question on a non-terminal state as waiting even without WAITING_FOR_INPUT', () => {
        expect(agentGroup({ state: 'RUNNING', question: 'Pick one' })).toBe('waiting');
        expect(agentGroup({ state: 'SUCCEEDED', question: 'Stale question' })).toBe('done');
        expect(agentGroup({ state: 'WAITING_FOR_INPUT', question: null })).toBe('waiting');
    });

    it('groups without dropping anyone, newest first inside each group', () => {
        const groups = groupAgents([doneOld, running, doneNew, blocked]);
        expect(groups.waiting.map((entry) => entry.jobId)).toEqual(['blocked']);
        expect(groups.active.map((entry) => entry.jobId)).toEqual(['running']);
        expect(groups.done.map((entry) => entry.jobId)).toEqual(['done-new', 'done-old']);
    });

    it('counts live work and stops polling once all are terminal', () => {
        const counts = agentCounts([running, blocked, doneNew, doneOld]);
        expect(counts).toEqual({ total: 4, live: 2, waiting: 1, finished: 2 });
        expect(hasLiveAgents([running, blocked])).toBe(true);
        expect(hasLiveAgents([doneNew, doneOld])).toBe(false);
        expect(hasLiveAgents([])).toBe(false);
    });
});

describe('agent card labels', () => {
    it('labels the person-shaped waiting state and keeps other labels from the app', () => {
        expect(agentStateLabel(agent({ jobId: 'a', state: 'WAITING_FOR_INPUT', question: 'Ship it?' }))).toBe('Waiting for your answer');
        expect(agentStateLabel(agent({ jobId: 'b', state: 'RUNNING' }))).toBe('Running');
        expect(agentTone(agent({ jobId: 'c', state: 'WAITING_FOR_INPUT', question: 'Ship it?' }))).toBe('warn');
        expect(agentTone(agent({ jobId: 'd', state: 'FAILED' }))).toBe('err');
        expect(agentTone(agent({ jobId: 'e', state: 'RUNNING' }))).toBe('info');
    });

    it('prefers a repository over a project and never invents one', () => {
        expect(agentPlace(agent({ jobId: 'a', state: 'RUNNING', repository: 'acme/shop', project: 'Shop' }))).toBe('acme/shop');
        expect(agentPlace(agent({ jobId: 'b', state: 'RUNNING', project: 'Shop' }))).toBe('Shop');
        expect(agentPlace(agent({ jobId: 'c', state: 'RUNNING' }))).toBe('No project');
    });

    it('turns the last activity into one readable line, preferring the message', () => {
        expect(agentActivity({ lastActivity: { type: 'agent.tool.call', message: 'Ran the tests', at: at(1) } })).toBe('Ran the tests');
        expect(agentActivity({ lastActivity: { type: 'agent.tool.call', message: '  ', at: at(1) } })).toBe('Used a tool');
        expect(agentActivity({ lastActivity: { type: 'job.running', message: null, at: at(1) } })).toBe('Started working');
        expect(agentActivity({ lastActivity: { type: 'something.new', message: null, at: at(1) } })).toBe('Activity');
        expect(agentActivity({ lastActivity: null })).toBe('No activity yet');
    });

    it('flattens a summary and cuts it without slicing a word in half mid-codepoint', () => {
        expect(agentSummaryExcerpt({ summary: '  Fixed\nthe   bug.  ' })).toBe('Fixed the bug.');
        const excerpt = agentSummaryExcerpt({ summary: 'word '.repeat(80) }, 20);
        expect(excerpt?.length).toBeLessThanOrEqual(20);
        expect(excerpt?.endsWith('…')).toBe(true);
        expect(agentSummaryExcerpt({ summary: '   ' })).toBeNull();
    });

    it('reports age and elapsed time, freezing elapsed for terminal agents', () => {
        expect(agentTiming(agent({ jobId: 'a', state: 'RUNNING', createdAt: at(10), updatedAt: at(1) }), now)).toEqual({ age: '10m ago', elapsed: '10m 0s' });
        expect(agentTiming(agent({ jobId: 'b', state: 'SUCCEEDED', createdAt: at(10), updatedAt: at(6) }), now)).toEqual({ age: '10m ago', elapsed: '4m 0s' });
    });
});

describe('inline progress and the task board', () => {
    const running = agent({ jobId: 'running', state: 'RUNNING', updatedAt: at(2), lastActivity: { type: 'agent.tool.call', message: 'Reading the checkout flow', at: at(2) } });
    const blocked = agent({ jobId: 'blocked', state: 'WAITING_FOR_INPUT', question: 'Which branch?', updatedAt: at(9) });
    const freshDone = agent({ jobId: 'fresh-done', state: 'SUCCEEDED', updatedAt: at(1), summary: 'Fixed the flaky checkout test.' });
    const staleDone = agent({ jobId: 'stale-done', state: 'SUCCEEDED', updatedAt: at(60) });

    it('shows waiting and working agents, and only recently finished ones', () => {
        const cards = inlineAgentCards([staleDone, freshDone, running, blocked], { now, limit: 10 });
        expect(cards.map((card) => card.jobId)).toEqual(['blocked', 'running', 'fresh-done']);
        expect(cards[0]).toMatchObject({ group: 'waiting', tone: 'warn', question: 'Which branch?', stateLabel: 'Waiting for your answer' });
        expect(cards[1]).toMatchObject({ group: 'active', pulse: true, activity: 'Reading the checkout flow' });
        expect(cards[2]?.group).toBe('done');
        expect(cards[2]?.summary).toBe('Fixed the flaky checkout test.');
    });

    it('keeps the limit but never hides blocked or running work behind finished cards', () => {
        const cards = inlineAgentCards([staleDone, freshDone, running, blocked], { now, limit: 2 });
        expect(cards.map((card) => card.jobId)).toEqual(['blocked', 'running']);
        expect(INLINE_AGENT_FINISHED_MS).toBe(15 * 60_000);
        expect(inlineAgentCards([], { now })).toEqual([]);
    });

    it('lays the board out as three stable columns with the same order as the rail', () => {
        const columns = agentBoardColumns([staleDone, freshDone, running, blocked]);
        expect(columns.map((column) => column.key)).toEqual(['waiting', 'active', 'done']);
        expect(columns.map((column) => column.agents.map((entry) => entry.jobId))).toEqual([['blocked'], ['running'], ['fresh-done', 'stale-done']]);
        expect(columns[0]?.hint).toContain('answer');
        expect(columns[2]?.hint).toContain('Finished');
    });
});

describe('agent form validation', () => {
    it('accepts a plain instruction and empty optional fields', () => {
        expect(validateAgentStart({ instruction: 'Fix the flaky checkout test' })).toBeNull();
        expect(validateAgentStart({ instruction: 'Review #12', title: 'Review 12', project: '', repository: '' })).toBeNull();
    });

    it('names every field that needs fixing', () => {
        expect(validateAgentStart({ instruction: '   ' })).toEqual({ instruction: 'Describe what the sub-agent should do.' });
        expect(validateAgentStart({ instruction: 'ok', title: 'ab' })).toEqual({ title: 'Give the title at least 3 characters.' });
        expect(validateAgentStart({ instruction: 'ok', project: 'p'.repeat(301) })).toMatchObject({ project: expect.stringContaining('300') });
        expect(validateAgentStart({ instruction: 'x'.repeat(MAX_AGENT_INSTRUCTION + 1), repository: 'r'.repeat(301) })).toMatchObject({
            instruction: expect.stringContaining('6,000'),
            repository: expect.stringContaining('300'),
        });
    });

    it('validates messages and answers against the same bound', () => {
        expect(validateAgentText('')).toBe('Write something first.');
        expect(validateAgentText('  ')).toBe('Write something first.');
        expect(validateAgentText('Use the staging branch')).toBeNull();
        expect(validateAgentText('x'.repeat(MAX_AGENT_TEXT + 1))).toContain('4,000');
    });
});
