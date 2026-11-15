import { describe, expect, it } from 'vitest';
import { buildSession, type JobEvent } from './session';
import { buildAgentTree, buildWaterfall, latestChildUpdates, minimapMarkers, transcriptCheckpoints, type TreeJob } from './job-cockpit';

const iso = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const event = (seq: number, type: string, payload: Record<string, unknown> | null = null, level = 'info', message: string | null = null, second = seq): JobEvent =>
    ({ id: `e${seq}`, seq, type, level, message, payload, createdAt: iso(second) }) as unknown as JobEvent;
const tool = (seq: number, id: string, name: string, input: unknown, done: Record<string, unknown> | null = {}) => [
    event(seq, 'agent.tool.started', { toolCallId: id, toolName: name, input: JSON.stringify(input) }),
    ...(done ? [event(seq + 1, 'agent.tool.completed', { toolCallId: id, ...done })] : []),
];

describe('waterfall', () => {
    const session = buildSession(
        [
            event(1, 'agent.turn.started', { turnId: 't1' }, 'info', null, 0),
            ...tool(2, 'c1', 'run_command', { command: 'bun test' }, { output: 'ok' }),
            event(4, 'agent.turn.completed', { turnId: 't1' }, 'info', null, 5),
            event(5, 'job.validating', null, 'info', null, 6),
            event(6, 'agent.turn.started', { turnId: 't2' }, 'info', null, 10),
            event(7, 'agent.turn.delta', { content: 'Done.' }, 'info', null, 11),
            event(8, 'agent.turn.completed', { turnId: 't2' }, 'info', null, 12),
        ],
        false,
    );

    it('lays out turns, tool calls, waits and phases', () => {
        const model = buildWaterfall(session, { live: false, minWaitMs: 1000 });
        expect(model?.rows.map((row) => row.kind)).toEqual(['turn', 'tool', 'wait', 'phase']);
        expect(model?.rows.find((row) => row.kind === 'turn')?.spans).toHaveLength(2);
        expect(model?.rows.find((row) => row.kind === 'tool')?.spans[0]).toMatchObject({ tone: 'ok', domId: 'tool-c1' });
        const wait = model?.rows.find((row) => row.kind === 'wait')?.spans[0];
        expect(wait).toMatchObject({ start: Date.parse(iso(5)), end: Date.parse(iso(10)) });
        expect(model?.rows.find((row) => row.kind === 'phase')?.spans[0].label).toBe('Validating the result');
    });

    it('marks failed calls and returns null without a session', () => {
        const failed = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }, 'info', null, 0),
            ...tool(2, 'x', 'run_command', { command: 'false' }, { isError: true }),
        ]);
        expect(buildWaterfall(failed, { live: false })?.rows.find((row) => row.kind === 'tool')?.spans[0].tone).toBe('err');
        expect(buildWaterfall(buildSession([]), { live: false })).toBeNull();
    });
});

describe('minimap', () => {
    it('marks errors, phases, questions and cards in transcript order', () => {
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }),
            ...tool(2, 'x', 'run_command', { command: 'false' }, { isError: true }),
            event(4, 'job.validating'),
            event(5, 'agent.questions', { questions: ['Which environment?'] }),
            event(6, 'agent.present', { card: { title: 'Plan', tone: 'info' } }),
        ]);
        const markers = minimapMarkers(session.items);
        expect(markers.map((marker) => marker.kind)).toEqual(['error', 'phase', 'question', 'artifact']);
        expect(markers.every((marker) => marker.domId && marker.position >= 0 && marker.position <= 1)).toBe(true);
        expect(markers.map((marker) => marker.position)).toEqual([...markers.map((marker) => marker.position)].sort((a, b) => a - b));
    });
});

describe('checkpoints', () => {
    it('lists turns, tool calls, phases, questions and artifacts with jump targets', () => {
        const session = buildSession([
            event(1, 'agent.turn.started', { turnId: 't' }, 'info', null, 0),
            event(2, 'agent.turn.delta', { content: 'Looking around.' }, 'info', null, 1),
            ...tool(3, 'c1', 'run_command', { command: 'bun test' }),
            event(5, 'agent.turn.completed', { turnId: 't' }, 'info', null, 5),
            event(6, 'job.validating', null, 'info', null, 6),
            event(7, 'agent.questions', { questions: ['Which environment?'] }),
            event(8, 'agent.present', { card: { title: 'Plan', tone: 'info' } }),
        ]);
        const checkpoints = transcriptCheckpoints(session);
        expect(checkpoints.map((checkpoint) => checkpoint.kind)).toEqual(['turn', 'tool', 'phase', 'question', 'artifact']);
        expect(checkpoints.every((checkpoint) => checkpoint.domId)).toBe(true);
        const text = session.items.find((item) => item.kind === 'text');
        expect(checkpoints[0].domId).toBe(text?.kind === 'text' ? `item-${text.key}` : '');
    });
});

describe('agent tree', () => {
    const current: TreeJob = { id: 'job', issueTitle: 'Main task', sourceRef: '#1', state: 'RUNNING', role: 'issue_solver', createdAt: iso(0) };
    const parent: TreeJob = { id: 'parent', issueTitle: 'Parent task', sourceRef: '#0', state: 'RUNNING', role: 'issue_solver', createdAt: iso(0) };
    const children: TreeJob[] = [
        { id: 'child', issueTitle: 'Child one', sourceRef: '#2', state: 'SUCCEEDED', role: 'issue_solver', createdAt: iso(1) },
        { id: 'child2', issueTitle: 'Child two', sourceRef: '#3', state: 'RUNNING', role: 'code_reviewer', createdAt: iso(2) },
    ];
    const treeEvent = (id: string, type: string, payload: Record<string, unknown>, createdAt: string, message: string | null = null) => ({ id, type, payload, createdAt, message });

    it('links the parent, this job and its children, with message edges', () => {
        const tree = buildAgentTree({
            job: current,
            parent,
            children,
            events: [
                treeEvent('e1', 'job.sub_agent_update', { childJobId: 'child' }, iso(5), 'Sub-agent “Child one” finished'),
                treeEvent('e2', 'agent.message_sent', { to: 'child' }, iso(6), 'Told another agent'),
                treeEvent('e3', 'agent.message_received', { fromJobId: 'child2' }, iso(7), 'A note from another agent'),
                treeEvent('e4', 'agent.parent_message_sent', { parentJobId: 'parent' }, iso(8), 'Told the parent'),
                treeEvent('e5', 'agent.message_sent', { to: 'all' }, iso(9), 'Broadcast'),
            ],
        });
        expect(tree.nodes.map((node) => node.kind)).toEqual(['parent', 'current', 'child', 'child']);
        expect(tree.edges.filter((edge) => edge.kind === 'spawn')).toHaveLength(3);
        expect(tree.edges.filter((edge) => edge.kind === 'message')).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ from: 'job', to: 'child', count: 1 }),
                expect.objectContaining({ from: 'child2', to: 'job', count: 1 }),
                expect.objectContaining({ from: 'job', to: 'parent', count: 1 }),
            ]),
        );
        expect(tree.edges.some((edge) => edge.to === 'all')).toBe(false);
        expect(tree.edges.find((edge) => edge.kind === 'update')).toMatchObject({ from: 'child', to: 'job', label: 'Sub-agent “Child one” finished' });
    });
});

describe('background dock', () => {
    it('keeps the latest update per child', () => {
        const updates = latestChildUpdates([
            event(1, 'job.sub_agent_spawned', { childJobId: 'child' }, 'info', 'Spawned sub-agent', 1),
            event(2, 'job.sub_agent_update', { childJobId: 'child' }, 'info', 'Started working', 5),
            event(3, 'agent.message_received', { fromJobId: 'child' }, 'info', 'A note from the child', 8),
            event(4, 'job.sub_agent_update', { childJobId: 'other' }, 'info', 'Other update', 9),
        ]);
        expect(updates.child).toMatchObject({ kind: 'message', message: 'A note from the child', at: iso(8) });
        expect(updates.other).toMatchObject({ kind: 'update', message: 'Other update' });
        expect(latestChildUpdates([])).toEqual({});
    });
});
