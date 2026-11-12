import { describe, expect, it } from 'vitest';
import type { QuestionForm } from '@agent-platform/api-contracts';
import type { AgentHostClient } from '../ahp/ahp-client';
import {
    AgentSessionService,
    type AgentSessionEvent,
    type AgentSessionInput,
} from './agent-session.service';

/** Drives the private-per-job chat handler directly; no AHP connection is needed for these actions. */
class TestableSession extends AgentSessionService {
    events: AgentSessionEvent[] = [];
    resolved: Array<{ status: 'completed' | 'failed' | 'needs_input'; error?: string }> = [];
    pendingQuestions: { value: string[]; form?: QuestionForm } = { value: [] };

    async dispatch(action: { type: string; [key: string]: unknown }) {
        const emit = async (event: AgentSessionEvent) => {
            this.events.push(event);
        };
        await this.handleChatAction(
            {} as AgentHostClient,
            { chatUri: 'ahp-chat:/test', handlers: { onEvent: emit } } as unknown as AgentSessionInput & {
                chatUri: string;
            },
            action,
            emit,
            () => undefined,
            (value) => {
                this.resolved.push(value);
            },
            () => undefined,
            { text: '', lastFlush: Date.now() },
            this.pendingQuestions,
        );
        return this.events;
    }
}

describe('AgentSessionService.handleChatAction', () => {
    it('emits reasoning content with its length, redacted', async () => {
        const session = new TestableSession();
        const content = 'weighing ghp_abcdefghijklmnopqrstuvwxyz0123 options';
        const events = await session.dispatch({ type: 'chat/reasoning', content });

        expect(events).toEqual([
            {
                type: 'reasoning',
                payload: { length: content.length, content: 'weighing [redacted] options' },
            },
        ]);
    });

    it('records cumulative token usage and clamps anything that is not a plain count', async () => {
        const session = new TestableSession();
        expect(await session.dispatch({ type: 'chat/usage', promptTokens: 120.9, completionTokens: -5, totalTokens: 'lots', requests: 2 })).toEqual([
            { type: 'usage', payload: { promptTokens: 120, completionTokens: 0, totalTokens: 0, requests: 2 } },
        ]);
    });

    it('records a guided form with its labels, validated; one that cannot be shown falls back to the plain list', async () => {
        const session = new TestableSession();
        const events = await session.dispatch({
            type: 'chat/questions',
            questions: ['Mode'],
            form: { title: 'Migration', questions: [{ id: 'mode', type: 'single', label: 'Mode', options: ['a', 'b'] }, { type: 'info', label: 'Heads up' }] },
        });
        expect(events[0]).toMatchObject({ type: 'questions', payload: { questions: ['Mode'], form: { title: 'Migration', steps: [{ questions: [{ id: 'mode', type: 'single' }, { type: 'info', required: false }] }] } } });
        expect(session.pendingQuestions.form?.title).toBe('Migration');

        const fallback = new TestableSession();
        const out = await fallback.dispatch({ type: 'chat/questions', questions: ['Which branch?'], form: { questions: [{ type: 'nonsense', label: 'x' }] } });
        expect(out[0]).toMatchObject({ type: 'questions', payload: { questions: ['Which branch?'], problems: expect.any(Array) } });
        expect((out[0].payload as Record<string, unknown>).form).toBeUndefined();
        expect(fallback.pendingQuestions.form).toBeUndefined();
    });

    it('ignores empty reasoning content', async () => {
        const session = new TestableSession();
        expect(await session.dispatch({ type: 'chat/reasoning', content: '' })).toEqual([]);
    });

    it('emits the reflection mode and ignores unknown values', async () => {
        const session = new TestableSession();
        expect(await session.dispatch({ type: 'chat/reflectionMode', mode: 'brief' })).toEqual([
            { type: 'reflection.mode', payload: { mode: 'brief' } },
        ]);
        expect(await session.dispatch({ type: 'chat/reflectionMode', mode: 'verbose' })).toHaveLength(1);
        expect(session.events.map((event) => event.type)).toEqual(['reflection.mode']);
    });

    it('carries tool input on tool.started, truncated and redacted', async () => {
        const session = new TestableSession();
        const input = `ghp_abcdefghijklmnopqrstuvwxyz0123 ${'x'.repeat(3000)}`;
        const events = await session.dispatch({
            type: 'chat/toolCallStart',
            toolCallId: 'call-1',
            toolName: 'read_file',
            input,
        });

        const payload = events[0]?.payload as Record<string, unknown>;
        expect(events[0]?.type).toBe('tool.started');
        expect(payload.toolCallId).toBe('call-1');
        expect(payload.toolName).toBe('read_file');
        expect(typeof payload.input).toBe('string');
        expect(String(payload.input)).not.toContain('ghp_');
        expect(String(payload.input).length).toBe(2000);
    });

    it('keeps the old tool.started payload shape when input is absent', async () => {
        const session = new TestableSession();
        const events = await session.dispatch({
            type: 'chat/toolCallStart',
            toolCallId: 'call-1',
            toolName: 'read_file',
        });

        expect(events).toEqual([
            {
                type: 'tool.started',
                message: 'Tool call started',
                payload: { toolCallId: 'call-1', toolName: 'read_file' },
            },
        ]);
    });

    it('carries output and isError on tool.completed, truncated and redacted', async () => {
        const session = new TestableSession();
        const events = await session.dispatch({
            type: 'chat/toolCallComplete',
            toolCallId: 'call-1',
            isError: true,
            output: `Bearer abcdefghijklmnop ${'y'.repeat(5000)}`,
        });

        const payload = events[0]?.payload as Record<string, unknown>;
        expect(events[0]?.type).toBe('tool.completed');
        expect(payload.toolCallId).toBe('call-1');
        expect(payload.isError).toBe(true);
        expect(String(payload.output)).not.toContain('abcdefghijklmnop');
        expect(String(payload.output).length).toBe(4000);
    });

    it('keeps the old tool.completed payload shape when output is absent', async () => {
        const session = new TestableSession();
        const events = await session.dispatch({ type: 'chat/toolCallComplete', toolCallId: 'call-1' });

        expect(events).toEqual([{ type: 'tool.completed', payload: { toolCallId: 'call-1' } }]);
    });

    it('chat/questions then chat/turnComplete resolves needs_input with normalized questions', async () => {
        const session = new TestableSession();
        await session.dispatch({
            type: 'chat/questions',
            questions: ['  Which branch? ', '', '   ', 42, 'x'.repeat(600), 'a', 'b', 'c', 'd', 'e'],
        });

        expect(session.events).toEqual([
            {
                type: 'questions',
                payload: { questions: ['Which branch?', 'x'.repeat(500), 'a', 'b', 'c'] },
            },
        ]);
        expect(session.resolved).toEqual([]);

        await session.dispatch({ type: 'chat/turnComplete', turnId: 't1' });

        expect(session.events.map((event) => event.type)).toEqual(['questions', 'turn.completed']);
        expect(session.resolved).toEqual([{ status: 'needs_input' }]);
        expect(session.pendingQuestions.value).toEqual(['Which branch?', 'x'.repeat(500), 'a', 'b', 'c']);
    });

    it('chat/questions with nothing usable does not park the turn', async () => {
        const session = new TestableSession();
        expect(await session.dispatch({ type: 'chat/questions', questions: ['', '   ', 7] })).toEqual([]);
        await session.dispatch({ type: 'chat/turnComplete', turnId: 't1' });
        expect(session.resolved).toEqual([{ status: 'completed' }]);
    });
});
