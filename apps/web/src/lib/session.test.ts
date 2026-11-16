import { describe, expect, it } from 'vitest';
import { ALL_FILTERS, buildSession, changeTotals, filterItems, finalText, sessionActivity, stripSpawnBlocks, type JobEvent } from './session';

const event = (seq: number, type: string, payload: Record<string, unknown> | null, createdAt = `2026-01-01T00:00:0${seq}Z`) =>
    ({ id: `e${seq}`, seq, type, level: 'info', message: null, payload, createdAt }) as unknown as JobEvent;

describe('buildSession', () => {
    it('folds deltas, tool calls and their end into one turn', () => {
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 'turn-1' }),
            event(2, 'agent.turn.delta', { content: 'Reading ' }),
            event(3, 'agent.turn.delta', { content: 'the code.' }),
            event(4, 'agent.tool.started', { toolCallId: 'c1', toolName: 'read_file' }),
            event(5, 'agent.tool.completed', { toolCallId: 'c1' }),
            event(6, 'agent.turn.completed', { turnId: 'turn-1' }),
        ]);

        expect(session.turns).toHaveLength(1);
        expect(session.turns[0].parts).toMatchObject([
            { kind: 'text', text: 'Reading the code.' },
            { kind: 'tool', id: 'c1', name: 'read_file', status: 'done' },
        ]);
        expect(session.toolCount).toBe(1);
        expect(session.startedAt).toBe('2026-01-01T00:00:01Z');
        expect(session.endedAt).toBe('2026-01-01T00:00:06Z');
    });

    it('keeps telemetry spans out of the transcript', () => {
        const session = buildSession([
            event(1, 'agent.span', { kind: 'tool', name: 'read_file', status: 'ok' }),
            event(2, 'agent.retry', { call: 'chat', attempt: 2 }),
            event(3, 'job.starting', null),
        ]);
        expect(session.items.filter((item) => item.kind === 'notice' && item.type.startsWith('agent.'))).toEqual([]);
    });

    it('renders agent notices with their label and collapses an identical repeat', () => {
        const notice = { kind: 'context_compacted', text: 'Context compacted: 40k → 12k tokens', step: 7 };
        const session = buildSession([
            event(1, 'agent.notice', { notice }),
            event(2, 'agent.notice', { notice }),
            event(3, 'agent.notice', { notice: { kind: 'repeated_error', text: 'The same test failed twice', step: 9 } }),
        ]);
        const notices = session.items.filter((item) => item.kind === 'notice');
        expect(notices).toHaveLength(2);
        expect(notices[0]).toMatchObject({ title: 'Context compacted', tone: 'info', message: 'Context compacted: 40k → 12k tokens' });
        expect(notices[1]).toMatchObject({ title: 'Repeated error', tone: 'warn' });
    });

    it('keeps a denied tool denied and ignores a repeated start for the same call', () => {
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }),
            event(2, 'agent.tool.started', { toolCallId: 'c1', toolName: 'rm' }),
            event(3, 'agent.tool.started', { toolCallId: 'c1', toolName: 'rm' }),
            event(4, 'agent.tool.confirmation', { toolCallId: 'c1', approved: false }),
            event(5, 'agent.tool.completed', { toolCallId: 'c1' }),
        ]);

        expect(session.toolCount).toBe(1);
        expect(session.turns[0].parts).toEqual([expect.objectContaining({ kind: 'tool', status: 'denied' })]);
    });

    it('opens a turn when tool events arrive before any turn.started', () => {
        const session = buildSession([
            event(1, 'agent.tool.started', { toolCallId: 'c9', toolName: 'list_files' }),
            event(2, 'agent.turn.delta', { content: 'done' }),
        ]);

        expect(session.turns).toHaveLength(1);
        expect(session.turns[0].parts.map((part) => part.kind)).toEqual(['tool', 'text']);
    });

    it('marks a tool that never ended as interrupted on a finished job, not still running', () => {
        const events = [
            event(1, 'agent.turn.started', { turnId: 't' }),
            event(2, 'agent.tool.started', { toolCallId: 'c1', toolName: 'run_command' }),
        ];
        expect(buildSession(events, true).turns[0].parts).toEqual([expect.objectContaining({ status: 'running' })]);
        expect(buildSession(events, false).turns[0].parts).toEqual([expect.objectContaining({ status: 'stopped' })]);
    });

    it('treats an approval as permission, not completion', () => {
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }),
            event(2, 'agent.tool.started', { toolCallId: 'c1', toolName: 'run_command' }),
            event(3, 'agent.tool.confirmation', { toolCallId: 'c1', approved: true }),
            event(4, 'agent.tool.completed', { toolCallId: 'c1' }),
        ], false);
        expect(session.turns[0].parts).toEqual([expect.objectContaining({ status: 'done' })]);
    });

    it('keeps the reasoning it was given and the tool input/output', () => {
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }),
            event(2, 'agent.reasoning', { content: 'The test fails because the parser splits on commas.' }),
            event(3, 'agent.tool.started', { toolCallId: 'c1', toolName: 'run_command', input: '{"command":"npm test"}' }),
            event(4, 'agent.tool.completed', { toolCallId: 'c1', output: '1 failed', isError: true }),
            event(5, 'agent.turn.delta', { content: 'Fixed.' }),
        ], false);

        expect(session.turns[0].parts).toMatchObject([
            { kind: 'reasoning', text: expect.stringContaining('parser') },
            { kind: 'tool', name: 'run_command', input: '{"command":"npm test"}', output: '1 failed', isError: true },
            { kind: 'text', text: 'Fixed.' },
        ]);
        expect(finalText(session)).toBe('Fixed.');
    });

    it('summarises what was done: tools, files and commands', () => {
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }),
            event(2, 'agent.tool.started', { toolCallId: 'a', toolName: 'read_file', input: '{"path":"src/a.ts"}' }),
            event(3, 'agent.tool.completed', { toolCallId: 'a', output: 'ok' }),
            event(4, 'agent.tool.started', { toolCallId: 'b', toolName: 'replace_in_file', input: '{"path":"src/a.ts"}' }),
            event(5, 'agent.tool.completed', { toolCallId: 'b', output: 'done' }),
            event(6, 'agent.tool.started', { toolCallId: 'c', toolName: 'run_command', input: '{"command":"bun test"}' }),
            event(7, 'agent.tool.completed', { toolCallId: 'c', output: 'ok' }),
        ], false);

        const activity = sessionActivity(session);
        expect(activity.files).toEqual([{ path: 'src/a.ts', edits: 1, reads: 1 }]);
        expect(activity.commands).toEqual([{ command: 'bun test', ok: true }]);
        expect(activity.tools[0]).toMatchObject({ name: 'read_file', count: 1 });
        expect(activity.tools).toHaveLength(3);
    });

    it('keeps the exact instructions sent to the agent', () => {
        const session = buildSession([
            event(1, 'agent.prompt', { prompt: 'Fix issue #135.\nRead the parser first.' }),
            event(2, 'agent.turn.started', { turnId: 't' }),
        ]);
        expect(session.task).toContain('Fix issue #135');
        expect(session.turns).toHaveLength(1);
    });

    it('hides the sub-agent directive and shortens /workspace paths', () => {
        expect(stripSpawnBlocks('Done.\n```agent-spawn\n{"requests":[]}\n```\n')).toBe('Done.');
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }),
            event(2, 'agent.tool.started', { toolCallId: 'a', toolName: 'write_file', input: '{"path":"/workspace/src/a.ts"}' }),
            event(3, 'agent.tool.completed', { toolCallId: 'a', output: 'ok' }),
        ], false);
        expect(sessionActivity(session).files[0].path).toBe('src/a.ts');
    });

    it('ignores everything that is not the agent session', () => {
        const session = buildSession([
            event(1, 'job.queued', null),
            event(2, 'agent.session.ready', { chatUri: 'ahp-chat:/1' }),
        ]);

        expect(session).toMatchObject({ turns: [], toolCount: 0, startedAt: null, endedAt: null });
    });
});

describe('richer session model', () => {
    const run = [
        event(1, 'agent.prompt', { prompt: 'Fix it' }),
        event(2, 'agent.turn.started', { turnId: 't' }),
        event(3, 'agent.reasoning', { content: 'Think about parser' }),
        event(4, 'agent.tool.started', { toolCallId: 'c1', toolName: 'run_command', input: { command: 'bun test' } }),
        event(6, 'agent.tool.completed', { toolCallId: 'c1', output: 'FAIL parser', isError: true }),
        event(7, 'agent.turn.delta', { content: 'Fixed ' }),
        event(8, 'agent.turn.delta', { content: 'it.' }),
        event(8, 'agent.usage', { promptTokens: 10, completionTokens: 5, totalTokens: 15, requests: 1 }),
        event(9, 'agent.usage', { promptTokens: 30, completionTokens: 9, totalTokens: 39, requests: 2 }),
    ];

    it('times tools, keeps object input and counts failures', () => {
        const session = buildSession(run);
        const tool = session.items.find((item) => item.kind === 'tool');
        expect(tool).toMatchObject({ tool: { durationMs: 2000, input: '{"command":"bun test"}', isError: true } });
        expect(session.toolErrors).toBe(1);
    });

    it('keeps the last cumulative usage and none when absent', () => {
        expect(buildSession(run).usage).toEqual({ promptTokens: 30, completionTokens: 9, totalTokens: 39, requests: 2 });
        expect(buildSession(run.slice(0, 5)).usage).toBeNull();
    });

    it('orders text, reasoning, tools and notices in one transcript', () => {
        const session = buildSession([...run.slice(0, 7), event(8, 'agent.harness_failed', null), event(9, 'agent.turn.delta', { content: 'More' })]);
        expect(session.items.map((item) => item.kind)).toEqual(['reasoning', 'tool', 'text', 'notice', 'text']);
    });

    it('collects changes per repository, created issues and refused spawns', () => {
        const session = buildSession([
            event(1, 'publication.changes', { repository: 'o/a', files: [{ path: 'x.ts', status: 'added', additions: 3, deletions: 1 }], total: 1, others: [{ repository: 'o/b', codePlugin: 'gitlab', files: [{ path: 'y.ts', status: 'deleted', additions: 0, deletions: 4 }] }] }),
            event(2, 'agent.issue_created', { platform: 'github', repository: 'o/b', number: 7, url: 'u', viaLink: 'L' }),
            event(3, 'agent.spawn_refused', null),
            event(4, 'job.sub_agent_spawned', { childJobId: 'child-1' }),
        ]);
        expect(session.changes.map((entry) => entry.repository)).toEqual(['o/a', 'o/b']);
        expect(changeTotals(session.changes)).toEqual({ files: 2, additions: 3, deletions: 5 });
        expect(session.issues[0]).toMatchObject({ number: 7, viaLink: 'L' });
        expect(session.refused).toHaveLength(1);
        expect(session.spawnedChildIds).toEqual(['child-1']);
    });

    it('marks questions answered once input was provided', () => {
        const session = buildSession([event(1, 'agent.questions', { questions: ['Which db?'] }), event(2, 'job.input_provided', {})]);
        expect(session.items[0]).toMatchObject({ kind: 'questions', answered: true });
    });

    it('filters by category and searches tool output', () => {
        const { items } = buildSession(run);
        expect(filterItems(items, ['tools']).map((item) => item.kind)).toEqual(['tool']);
        expect(filterItems(items, ALL_FILTERS, 'fail parser')).toHaveLength(1);
        expect(filterItems(items, ['messages'], 'parser')).toHaveLength(0);
    });
});

describe('agent cards', () => {
    it('turns agent.present into a transcript item that is searchable and counted as a message', () => {
        const session = buildSession([event(1, 'agent.present', { card: { title: 'Plan', tone: 'success', checklist: [{ text: 'Write the migration', done: true }], links: [{ url: 'javascript:alert(1)' }, { url: 'https://example.com/pr/1', label: 'PR' }] } })]);
        expect(session.items).toHaveLength(1);
        const [item] = session.items;
        expect(item).toMatchObject({ kind: 'present', card: { title: 'Plan', tone: 'success' } });
        // Only http(s) links survive.
        expect(item.kind === 'present' && item.card.links).toEqual([{ label: 'PR', url: 'https://example.com/pr/1' }]);
        expect(filterItems(session.items, ['messages'], 'migration')).toHaveLength(1);
        expect(filterItems(session.items, ['system'])).toHaveLength(0);
    });

    it('ignores a card with nothing to show', () => {
        expect(buildSession([event(1, 'agent.present', { card: { tone: 'info' } })]).items).toHaveLength(0);
    });
});

describe('living cards', () => {
    it('a later card with the same key replaces the earlier one in place', () => {
        const session = buildSession([
            event(1, 'agent.present', { card: { key: 'plan', title: 'Plan', progress: { done: 0, total: 2 }, checklist: [{ text: 'A' }, { text: 'B' }] } }),
            event(2, 'agent.present', { card: { title: 'Other', body: 'x' } }),
            event(3, 'agent.present', { card: { key: 'plan', title: 'Plan', progress: { done: 1, total: 2 }, checklist: [{ text: 'A', done: true }, { text: 'B', active: true }] } }),
        ]);
        expect(session.items).toHaveLength(2);
        expect(session.items[0]).toMatchObject({ kind: 'present', card: { key: 'plan', progress: { done: 1, total: 2 }, checklist: [{ done: true }, { active: true }] } });
        expect(session.items[1]).toMatchObject({ card: { title: 'Other' } });
    });
});
