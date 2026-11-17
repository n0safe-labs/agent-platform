import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AssistantAgentsService, isAssistantSubAgent, subAgentPrompt } from './assistant-agents.service';
import { TOOL_DEFINITIONS } from './assistant-tools';

type Row = Record<string, any>;

const CONVERSATION = '00000000-0000-0000-0000-0000000000c1';
const OTHER_CONVERSATION = '00000000-0000-0000-0000-0000000000c2';
const AGENT_A = '11111111-1111-1111-1111-111111111111';
const AGENT_B = '22222222-2222-2222-2222-222222222222';

const job = (over: Row = {}): Row => ({
    id: AGENT_A,
    state: 'RUNNING',
    role: 'investigator',
    issueTitle: 'Find the checkout flow',
    repositoryFullName: 'N0SAFE/deployer',
    sourceScope: 'N0SAFE/deployer',
    target: { type: 'task', assistantSubAgent: true },
    originConversationId: CONVERSATION,
    resultSummary: null,
    createdAt: new Date('2026-11-16T09:00:00Z'),
    updatedAt: new Date('2026-11-16T09:01:00Z'),
    ...over,
});

function build(input: { conversations?: Row[]; jobs?: Row[]; events?: Record<string, Row[]>; existingKeyJob?: Row | null } = {}) {
    const conversations = input.conversations ?? [
        { id: CONVERSATION, owner: 'sam', scope: null },
        { id: OTHER_CONVERSATION, owner: 'kim', scope: null },
    ];
    const jobs = input.jobs ?? [job()];
    const conversationsRepo = {
        findOwned: vi.fn(async (id: string, owner: string) => conversations.find((row) => row.id === id && row.owner === owner) ?? null),
        assistantAgents: vi.fn(async () => jobs.filter((row) => row.originConversationId === CONVERSATION && (row.target as Row)?.assistantSubAgent === true)),
    };
    const jobsRepository = {
        list: vi.fn(async () => ({ jobs, total: jobs.length })),
        findByIdempotencyKey: vi.fn(async () => input.existingKeyJob ?? null),
        patch: vi.fn(async (id: string, values: Row) => {
            const found = jobs.find((row) => row.id === id) ?? job({ id, state: 'QUEUED' });
            return { ...found, ...values, updatedAt: new Date('2026-11-16T09:02:00Z') };
        }),
    };
    const events = input.events ?? {};
    const jobsService = {
        getJobOrThrow: vi.fn(async (id: string) => jobs.find((row) => row.id === id) ?? job({ id })),
        getEvents: vi.fn(async (id: string) => events[id] ?? []),
        answer: vi.fn(async (id: string) => ({ job: job({ ...jobs.find((row) => row.id === id), id, state: 'QUEUED' }) })),
        cancel: vi.fn(async (id: string) => job({ id, state: 'CANCELLED' })),
    };
    const control = { steer: vi.fn(async () => job()) };
    const created = job({ id: AGENT_B, state: 'QUEUED', issueTitle: 'Investigate: find the checkout flow', target: { type: 'task', request: {} }, originConversationId: null });
    const reviews = { request: vi.fn(async () => ({ job: created, created: true })) };
    const plugin = {
        manifest: { id: 'github' },
        workSource: { listScopes: async () => [{ id: 'N0SAFE/deployer', label: 'N0SAFE/deployer', kind: 'repository' }] },
        codeHost: { listRepositories: async () => [{ fullName: 'N0SAFE/deployer' }] },
    };
    const registry = { enabledWith: vi.fn(async () => [{ plugin, ctx: {} }]) };
    const service = new AssistantAgentsService(registry as any, conversationsRepo as any, jobsService as any, jobsRepository as any, control as any, reviews as any);
    return { service, conversationsRepo, jobsRepository, jobsService, control, reviews, created };
}

describe('assistant sub-agents: listing', () => {
    it('shows only the sub-agents of that conversation, newest first, with activity and question', async () => {
        const older = job({ id: AGENT_A, state: 'SUCCEEDED', issueTitle: 'Older', resultSummary: 'Root cause: the token expires.\nMore detail.' });
        const newest = job({ id: AGENT_B, state: 'WAITING_FOR_INPUT', issueTitle: 'Newer' });
        const normal = job({ id: '33333333-3333-3333-3333-333333333333', target: { type: 'task' }, issueTitle: 'Not a sub-agent' });
        const b = build({
            jobs: [newest, normal, older],
            events: {
                [AGENT_A]: [
                    { type: 'job.started', message: 'Started', createdAt: '2026-11-16T09:00:01.000Z' },
                    { type: 'agent.span', message: null, createdAt: '2026-11-16T09:00:02.000Z', payload: null },
                    { type: 'agent.span', message: null, createdAt: '2026-11-16T09:00:03.000Z', payload: null },
                ],
                [AGENT_B]: [
                    { type: 'job.started', message: 'Started', createdAt: '2026-11-16T09:01:01.000Z' },
                    { type: 'agent.questions', message: null, createdAt: '2026-11-16T09:01:05.000Z', payload: { questions: ['Which branch?', 'Which environment?'] } },
                ],
            },
        });

        const agents = await b.service.list(CONVERSATION, 'sam');

        expect(b.conversationsRepo.assistantAgents).toHaveBeenCalledWith(CONVERSATION);
        expect(agents.map((agent) => agent.id)).toEqual([AGENT_B, AGENT_A]);
        expect(agents[0]).toMatchObject({
            state: 'WAITING_FOR_INPUT',
            question: '1. Which branch?\n2. Which environment?',
            lastActivity: { type: 'agent.questions', at: '2026-11-16T09:01:05.000Z' },
        });
        expect(agents[1]).toMatchObject({ summary: 'Root cause: the token expires.\nMore detail.', question: null, lastActivity: { type: 'job.started' } });
        expect(isAssistantSubAgent(normal as any)).toBe(false);
    });

    it('refuses another person\'s conversation before reading any job', async () => {
        const b = build();
        await expect(b.service.list(CONVERSATION, 'kim')).rejects.toThrow(NotFoundException);
        expect(b.conversationsRepo.assistantAgents).not.toHaveBeenCalled();
    });
});

describe('assistant sub-agents: transcript', () => {
    it('returns what one agent did, for the owner only', async () => {
        const events = [
            { type: 'agent.tool.call', message: 'Reading the checkout flow', createdAt: '2026-11-16T09:01:01.000Z', payload: { name: 'read_file' } },
            { type: 'agent.message', message: 'The token is refreshed in checkout.ts', createdAt: '2026-11-16T09:01:02.000Z', payload: null },
        ];
        const b = build({ events: { [AGENT_A]: events } });

        await expect(b.service.transcript(CONVERSATION, AGENT_A, 'sam', 50)).resolves.toEqual(events);
        expect(b.jobsService.getEvents).toHaveBeenCalledWith(AGENT_A, 0, 50, true);
        await expect(b.service.transcript(CONVERSATION, AGENT_A, 'kim')).rejects.toThrow(NotFoundException);
    });
});

describe('assistant sub-agents: starting', () => {
    it('creates an investigator task job marked as a sub-agent and owned by the conversation', async () => {
        const b = build();
        const agent = await b.service.start(CONVERSATION, 'sam', { instruction: 'find where the checkout token is refreshed', title: 'Checkout token', repository: 'N0SAFE/deployer' });

        expect(b.reviews.request).toHaveBeenCalledWith(
            { repository: 'github:N0SAFE/deployer', target: { type: 'task' }, mode: 'investigate', instruction: subAgentPrompt('find where the checkout token is refreshed') },
            'sam',
        );
        expect(subAgentPrompt('x')).toContain('Ask ONE short question only when you are blocked');
        expect(b.jobsRepository.patch).toHaveBeenCalledWith(
            AGENT_B,
            expect.objectContaining({
                originConversationId: CONVERSATION,
                issueTitle: 'Checkout token',
                target: expect.objectContaining({ type: 'task', assistantSubAgent: true }),
                idempotencyKey: expect.stringMatching(/^[0-9a-f]{48}$/),
            }),
        );
        expect(agent).toMatchObject({ id: AGENT_B, title: 'Checkout token', state: 'QUEUED' });
    });

    it('uses the conversation scope when no project is named, and returns the job that already has the instruction', async () => {
        const existing = job({ id: AGENT_A, originConversationId: CONVERSATION });
        const b = build({ conversations: [{ id: CONVERSATION, owner: 'sam', scope: 'github:N0SAFE/deployer' }], existingKeyJob: existing });
        const agent = await b.service.start(CONVERSATION, 'sam', { instruction: 'same question' });
        expect(agent.id).toBe(AGENT_A);
        expect(b.reviews.request).not.toHaveBeenCalled();
        expect(b.jobsRepository.patch).not.toHaveBeenCalled();
    });

    it('never takes over a job another conversation already owns', async () => {
        const b = build();
        b.created.originConversationId = OTHER_CONVERSATION;
        await expect(b.service.start(CONVERSATION, 'sam', { instruction: 'find it', repository: 'N0SAFE/deployer' })).rejects.toThrow(ConflictException);
        expect(b.jobsRepository.patch).not.toHaveBeenCalled();
    });
});

describe('assistant sub-agents: steering, answering, stopping', () => {
    it('steers a running agent of the conversation with the person as the actor', async () => {
        const b = build();
        await b.service.message(CONVERSATION, AGENT_A, 'look at the tests too', 'sam');
        expect(b.control.steer).toHaveBeenCalledWith(AGENT_A, 'look at the tests too', 'note', 'sam');
    });

    it('refuses to steer a finished agent', async () => {
        const b = build({ jobs: [job({ state: 'SUCCEEDED' })] });
        await expect(b.service.message(CONVERSATION, AGENT_A, 'more', 'sam')).rejects.toThrow(ConflictException);
        expect(b.control.steer).not.toHaveBeenCalled();
    });

    it('answers only an agent waiting for input', async () => {
        const waiting = build({ jobs: [job({ state: 'WAITING_FOR_INPUT' })] });
        await waiting.service.answer(CONVERSATION, AGENT_A, 'main', 'sam');
        expect(waiting.jobsService.answer).toHaveBeenCalledWith(AGENT_A, 'main', 'sam');

        const running = build({ jobs: [job({ state: 'RUNNING' })] });
        await expect(running.service.answer(CONVERSATION, AGENT_A, 'main', 'sam')).rejects.toThrow(ConflictException);
        expect(running.jobsService.answer).not.toHaveBeenCalled();
    });

    it('stops only an agent of this conversation, with the reason', async () => {
        const b = build();
        await b.service.stop(CONVERSATION, AGENT_A, 'not needed any more', 'sam');
        expect(b.jobsService.cancel).toHaveBeenCalledWith(AGENT_A, 'not needed any more', 'sam');

        const foreign = build({ jobs: [job({ originConversationId: OTHER_CONVERSATION })] });
        await expect(foreign.service.stop(CONVERSATION, AGENT_A, undefined, 'sam')).rejects.toThrow(NotFoundException);
        expect(foreign.jobsService.cancel).not.toHaveBeenCalled();

        const plain = build({ jobs: [job({ target: { type: 'task' } })] });
        await expect(plain.service.stop(CONVERSATION, AGENT_A, undefined, 'sam')).rejects.toThrow(NotFoundException);
        expect(plain.jobsService.cancel).not.toHaveBeenCalled();
    });

    it('refuses every operation on another person\'s conversation', async () => {
        const b = build();
        await expect(b.service.message(CONVERSATION, AGENT_A, 'x', 'kim')).rejects.toThrow(NotFoundException);
        await expect(b.service.answer(CONVERSATION, AGENT_A, 'x', 'kim')).rejects.toThrow(NotFoundException);
        await expect(b.service.stop(CONVERSATION, AGENT_A, undefined, 'kim')).rejects.toThrow(NotFoundException);
        expect(b.control.steer).not.toHaveBeenCalled();
        expect(b.jobsService.answer).not.toHaveBeenCalled();
        expect(b.jobsService.cancel).not.toHaveBeenCalled();
    });
});

describe('the sub-agent tools', () => {
    const definition = (name: string) => TOOL_DEFINITIONS.find((tool) => tool.name === name);

    it('exist once each and say how they differ from background work', () => {
        const names = TOOL_DEFINITIONS.map((tool) => tool.name);
        for (const name of ['start_agent', 'list_agents', 'message_agent', 'answer_agent', 'stop_agent']) expect(names.filter((entry) => entry === name)).toHaveLength(1);
        expect(definition('start_agent')!.description).toMatch(/inside this chat/);
        expect(definition('start_agent')!.description).toMatch(/start_investigation/);
        expect(definition('start_agent')!.description).toMatch(/cannot answer directly/);
        expect(definition('answer_agent')!.description).toMatch(/waiting for input/);
        expect(definition('message_agent')!.parameters).toMatchObject({ required: ['agentId', 'text'] });
        expect(definition('stop_agent')!.parameters).toMatchObject({ required: ['agentId'] });
    });
});
