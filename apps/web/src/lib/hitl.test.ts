import { describe, expect, it } from 'vitest';
import {
    checkpointDomId,
    checkpointStateSummary,
    composeRetryFeedback,
    debugDuration,
    debugSteps,
    explainNoticePrompt,
    explainToolPrompt,
    planApproval,
    requestDomId,
} from './hitl';
import type { JobEvent, Session, TranscriptItem, ToolPart } from './session';

const tool = (overrides: Partial<ToolPart> = {}): ToolPart => ({
    kind: 'tool',
    id: 't1',
    name: 'Bash',
    status: 'done',
    startedAt: '2026-01-01T10:00:00.000Z',
    endedAt: '2026-01-01T10:00:01.200Z',
    durationMs: 1200,
    input: '{"command":"bun test"}',
    ...overrides,
});

const event = (type: string, message: string | null = null, payload: Record<string, unknown> | null = null): JobEvent => ({
    id: type,
    seq: 1,
    type,
    level: 'info',
    message,
    payload,
    createdAt: '2026-01-01T10:00:00.000Z',
});

const item = (value: unknown): TranscriptItem => value as TranscriptItem;

const session = (items: TranscriptItem[]): Pick<Session, 'items' | 'turns'> => ({
    items,
    turns: [
        { id: 'turn-1', startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T10:00:05.000Z', parts: [] },
        { id: 'turn-2', startedAt: '2026-01-01T10:00:05.000Z', endedAt: '2026-01-01T10:00:10.000Z', parts: [] },
    ],
});

describe('composeRetryFeedback', () => {
    it('labels only what was filled in', () => {
        expect(composeRetryFeedback({ failed: ' tests failed ', constraint: '', differently: 'run them first' })).toBe('What went wrong: tests failed\nDo differently: run them first');
    });

    it('is empty when nothing was said', () => {
        expect(composeRetryFeedback({ failed: '', constraint: '  ', differently: '' })).toBe('');
    });

    it('caps at the note limit', () => {
        expect(composeRetryFeedback({ failed: 'x'.repeat(5000), constraint: '', differently: '' }).length).toBe(4000);
    });
});

describe('explain prompts', () => {
    it('names the tool, action and status', () => {
        const prompt = explainToolPrompt(tool());
        expect(prompt).toContain('Tool: Bash');
        expect(prompt).toContain('Status: done');
        expect(prompt).toContain('Input:');
    });

    it('describes a notice by its event type', () => {
        const prompt = explainNoticePrompt({ type: 'job.validating', title: 'Validating the result', message: null, tone: 'info' });
        expect(prompt).toContain('Event: job.validating');
        expect(prompt).toContain('Title: Validating the result');
    });
});

describe('requestDomId', () => {
    const notice = item({
        kind: 'notice',
        key: 'n-1',
        at: '2026-01-01T10:00:00.000Z',
        event: event('agent.capability_requested', null, { requests: [{ id: 'req-1' }] }),
        type: 'agent.capability_requested',
        title: 'Capability requested',
        tone: 'warn',
        message: null,
    });

    it('finds the item that announced the request', () => {
        expect(requestDomId([notice], 'req-1')).toBe('item-n-1');
    });

    it('is null for an unknown request', () => {
        expect(requestDomId([notice], 'req-2')).toBeNull();
    });
});

describe('checkpointDomId', () => {
    const state: Pick<Session, 'items' | 'turns'> = session([
        item({ kind: 'text', key: 'm-1', at: '2026-01-01T10:00:02.000Z', text: 'first' }),
        item({ kind: 'tool', key: 't-1', at: '2026-01-01T10:00:07.000Z', tool: tool({ id: 'tool-9' }) }),
    ]);

    it('uses an explicit tool id', () => {
        expect(checkpointDomId({ step: 0, state: { toolCallId: 'tool-9' }, createdAt: '' }, state)).toBe('tool-tool-9');
    });

    it('falls back to the step as the turn index', () => {
        expect(checkpointDomId({ step: 0, state: {}, createdAt: '' }, state)).toBe('item-m-1');
        expect(checkpointDomId({ step: 1, state: {}, createdAt: '' }, state)).toBe('tool-tool-9');
    });

    it('is null when the step has no turn', () => {
        expect(checkpointDomId({ step: 9, state: {}, createdAt: '' }, state)).toBeNull();
    });

    it('summarizes metadata without dumping it', () => {
        expect(checkpointStateSummary({ paths: 3, hash: 'abc', nested: { a: 1 }, another: true })).toBe('paths: 3 · hash: abc · nested: object · +1');
        expect(checkpointStateSummary({})).toBe('No metadata');
    });
});

describe('planApproval', () => {
    it('prefers an unanswered plan question while the job waits', () => {
        const found = planApproval(session([item({ kind: 'questions', key: 'q-1', at: '', questions: ['Approve this plan?'], answered: false })]), 'WAITING_FOR_INPUT');
        expect(found).toMatchObject({ source: 'question', domId: 'item-q-1', awaitingAnswer: true });
    });

    it('finds a plan card when no question is open', () => {
        const found = planApproval(session([item({ kind: 'present', key: 'p-1', at: '', card: { key: 'plan', title: 'Implementation plan', tone: 'info' } })]), 'RUNNING');
        expect(found).toMatchObject({ source: 'card', domId: 'item-p-1', awaitingAnswer: false });
    });

    it('treats a plan card as answerable while the job waits', () => {
        const found = planApproval(session([item({ kind: 'present', key: 'p-1', at: '', card: { key: 'plan', title: 'Implementation plan', tone: 'info' } })]), 'WAITING_FOR_INPUT');
        expect(found?.awaitingAnswer).toBe(true);
    });

    it('ignores unrelated questions and cards', () => {
        expect(planApproval(session([item({ kind: 'questions', key: 'q-1', at: '', questions: ['Which branch?'], answered: false })]), 'WAITING_FOR_INPUT')).toBeNull();
        expect(planApproval(session([item({ kind: 'present', key: 'p-1', at: '', card: { title: 'Test results', tone: 'success' } })]), 'RUNNING')).toBeNull();
    });
});

describe('debugSteps', () => {
    it('lists tool calls with duration and treats a failed call as an error', () => {
        const steps = debugSteps([
            item({ kind: 'tool', key: 't-1', at: '2026-01-01T10:00:00.000Z', tool: tool({ isError: true, output: 'boom\nstack' }) }),
            item({ kind: 'notice', key: 'n-1', at: '2026-01-01T10:00:01.000Z', event: event('job.validating'), type: 'job.validating', title: 'Validation failed', tone: 'err', message: 'two problems' }),
        ]);
        expect(steps.map((step) => step.error)).toEqual(['boom', 'two problems']);
        expect(steps[0]?.durationMs).toBe(1200);
        expect(steps[1]?.tool).toBe('—');
    });

    it('has no steps in an empty session', () => {
        expect(debugSteps([])).toEqual([]);
    });

    it('prints short and long durations', () => {
        expect(debugDuration(340)).toBe('340ms');
        expect(debugDuration(12_000)).toBe('12s');
        expect(debugDuration(null)).toBe('—');
    });
});
