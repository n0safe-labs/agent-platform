import { describe, expect, it } from 'vitest';
import { exportFileName, sessionToMarkdown } from './session-export';
import { buildSession, type JobEvent } from './session';
import { stateMeta } from './format';

const event = (seq: number, type: string, payload: Record<string, unknown> | null, message: string | null = null) =>
    ({ id: `e${seq}`, seq, type, level: 'info', message, payload, createdAt: `2026-01-01T00:00:0${seq}Z` }) as unknown as JobEvent;

const job = { sourceRef: 'PORTAL-12', issueTitle: 'Login is slow', state: 'SUCCEEDED', repositoryFullName: 'acme/portal', agentProvider: 'openai', agentModel: 'm', pullRequestUrl: 'https://x/pr/1', durationMs: 65_000 };

const session = buildSession([
    event(1, 'agent.turn.started', { turnId: 't' }),
    event(2, 'agent.turn.delta', { content: 'Looking at the login code.' }),
    event(3, 'agent.tool.started', { toolCallId: 'c1', toolName: 'Edit', input: JSON.stringify({ file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }) }),
    event(4, 'agent.tool.completed', { toolCallId: 'c1', output: 'SECRET OUTPUT' }),
    event(5, 'agent.present', { card: { title: 'Plan', checklist: [{ text: 'Fix', done: true }, { text: 'Test' }], table: { columns: ['a', 'b'], rows: [['1', 'x|y']] } } }),
    event(6, 'agent.turn.completed', { turnId: 't' }),
    event(7, 'publication.changes', { repository: 'acme/portal', files: [{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 }], total: 1 }),
]);

describe('sessionToMarkdown', () => {
    const md = sessionToMarkdown(job, session);

    it('starts with the ticket and the facts', () => {
        expect(md).toMatch(/^# PORTAL-12: Login is slow\n/);
        expect(md).toContain('- State: succeeded');
        expect(md).toContain('- Took: 1m 5s');
        expect(md).toContain('- Pull request: https://x/pr/1');
    });

    it('keeps the agent words, what it did, and what it showed', () => {
        expect(md).toContain('Looking at the login code.');
        expect(md).toContain('- Edited `src/a.ts` (+1 −1)');
        expect(md).toContain('**Plan**');
        expect(md).toContain('- [x] Fix');
        expect(md).toContain('- [ ] Test');
        expect(md).toContain('| 1 | x\\|y |');
    });

    it('lists the changed files and never includes tool output', () => {
        expect(md).toContain('## Changed files');
        expect(md).toContain('- modified `src/a.ts` (+1 −1)');
        expect(md).not.toContain('SECRET OUTPUT');
    });

    it('leaves out reasoning and the task unless asked', () => {
        const withReasoning = buildSession([event(1, 'agent.reasoning', { content: 'thinking hard' }), event(2, 'agent.prompt', { prompt: 'the task text' })]);
        expect(sessionToMarkdown(job, withReasoning)).not.toContain('thinking hard');
        expect(sessionToMarkdown(job, withReasoning, { reasoning: true })).toContain('> Reasoning: thinking hard');
        expect(sessionToMarkdown(job, withReasoning, { task: true })).toContain('> the task text');
    });
});

describe('exportFileName and stateMeta', () => {
    it('makes a safe file name', () => {
        expect(exportFileName({ sourceRef: 'acme/app#7' })).toBe('acme-app-7.md');
        expect(exportFileName({ sourceRef: '///' })).toBe('session.md');
    });

    it('says what a waiting job waits for', () => {
        expect(stateMeta({ state: 'WAITING_FOR_INPUT', waitingFor: 'access' }).label).toBe('Waiting for approval');
        expect(stateMeta({ state: 'WAITING_FOR_INPUT', waitingFor: 'answer' }).label).toBe('Waiting for answer');
        expect(stateMeta({ state: 'WAITING_FOR_INPUT' }).label).toBe('Waiting for input');
        expect(stateMeta({ state: 'RUNNING', waitingFor: null }).label).toBe('Running');
        expect(stateMeta({ state: 'NEW_STATE' })).toEqual({ label: 'NEW_STATE', tone: 'plain' });
    });
});
