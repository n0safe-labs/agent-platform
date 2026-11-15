import { describe, expect, it } from 'vitest';
import {
    buildReproBundle,
    buildSnapshot,
    checkpointEventIndex,
    clampIndex,
    diffBetween,
    diffSnapshots,
    parseAnnotations,
    playbackDelay,
    replayInstructions,
    serializeAnnotations,
    stepIndex,
    type ReproJob,
} from './time-travel';
import type { JobEvent } from './session';

const event = (seq: number, type: string, payload: Record<string, unknown> | null = null, message: string | null = null): JobEvent => ({
    id: `e-${seq}`,
    seq,
    type,
    level: 'info',
    message,
    payload,
    createdAt: `2026-01-01T10:00:${String(seq).padStart(2, '0')}.000Z`,
});

const events: JobEvent[] = [
    event(1, 'agent.prompt', { prompt: 'Fix the failing test' }),
    event(2, 'job.queued', { state: 'QUEUED', previous: [] }),
    event(3, 'agent.tool.started', { toolCallId: 't1', toolName: 'Bash', input: '{"command":"bun test"}' }),
    event(4, 'publication.changes', { repository: 'acme/app', files: [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }] }),
    event(5, 'agent.tool.completed', { toolCallId: 't1', output: '3 tests passed' }),
    event(6, 'job.input_provided', null, 'Answered the agent'),
    event(7, 'publication.changes', { repository: 'acme/app', files: [
        { path: 'src/a.ts', status: 'modified', additions: 3, deletions: 1 },
        { path: 'src/b.ts', status: 'added', additions: 5, deletions: 0 },
    ] }),
    event(8, 'job.running', { state: 'RUNNING', previous: ['QUEUED'] }),
];

const job: ReproJob = {
    id: '11111111-2222-3333-4444-555555555555',
    state: 'SUCCEEDED',
    role: 'issue_solver',
    trigger: 'manual',
    repositoryFullName: 'acme/app',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    sourceRef: 'acme/app#7',
    issueNumber: 7,
    issueTitle: 'Fix the failing test',
    baseRef: 'main',
    baseSha: 'abc123',
    branchName: 'agent/fix-test',
    agentProvider: 'acp',
    agentModel: 'model-x',
    workerRuntime: 'docker',
    timeoutSeconds: 3600,
    createdAt: '2026-01-01T10:00:00.000Z',
    startedAt: '2026-01-01T10:00:01.000Z',
    finishedAt: null,
    failureKind: null,
    failureMessage: null,
    pullRequestUrl: null,
    prompt: null,
};

describe('event cursor', () => {
    it('clamps instead of wrapping or inventing an index', () => {
        expect(clampIndex(-3, 4)).toBe(0);
        expect(clampIndex(9, 4)).toBe(3);
        expect(clampIndex(Number.NaN, 4)).toBe(0);
        expect(clampIndex(0, 0)).toBe(0);
        expect(stepIndex(3, 4, 1)).toBe(3);
        expect(stepIndex(0, 4, -1)).toBe(0);
        expect(stepIndex(1, 4, 2)).toBe(3);
        expect(stepIndex(0, 0, 1)).toBe(0);
    });

    it('turns a speed into a step interval', () => {
        expect(playbackDelay(1)).toBe(1000);
        expect(playbackDelay(0.5)).toBe(2000);
        expect(playbackDelay(4)).toBe(250);
        expect(playbackDelay(0)).toBe(1000);
    });
});

describe('snapshots and diff', () => {
    it('accumulates files, tool status, state changes and decisions up to a step', () => {
        const early = buildSnapshot(events, 2);
        expect(early.files).toHaveLength(0);
        expect(early.tools[0]?.detail).toContain('running');
        expect(early.state.map((entry) => entry.label)).toEqual(['→ QUEUED']);

        const late = buildSnapshot(events, 7);
        expect(late.files.map((entry) => entry.label)).toEqual(['src/a.ts', 'src/b.ts']);
        expect(late.files[0]?.detail).toContain('+3 −1');
        expect(late.tools[0]?.detail).toContain('done');
        expect(late.decisions[0]?.detail).toContain('Answered the agent');
        expect(late.state.map((entry) => entry.label)).toEqual(['→ QUEUED', '→ RUNNING']);
    });

    it('has an empty snapshot before the first event', () => {
        expect(buildSnapshot(events, -1)).toEqual({ files: [], tools: [], state: [], decisions: [] });
        expect(buildSnapshot([], 0)).toEqual({ files: [], tools: [], state: [], decisions: [] });
    });

    it('reports only real additions, removals and changes between two steps', () => {
        const diff = diffBetween(events, 2, 7);
        expect(diff.files.map((row) => [row.label, row.change])).toEqual([['src/a.ts', 'added'], ['src/b.ts', 'added']]);
        expect(diff.tools.map((row) => [row.label, row.change])).toEqual([['Bash #t1', 'changed']]);
        expect(diff.tools[0]?.before).toContain('running');
        expect(diff.tools[0]?.after).toContain('done');
        expect(diff.state.map((row) => row.label)).toEqual(['→ RUNNING']);
        expect(diff.decisions.map((row) => row.label)).toEqual(['Input Provided']);
        expect(diff.counts).toEqual({ files: 2, tools: 1, state: 1, decisions: 1 });
    });

    it('shows a file change once its counters move, and nothing for the same step', () => {
        const fileDiff = diffBetween(events, 3, 6);
        expect(fileDiff.files[0]).toMatchObject({ label: 'src/a.ts', change: 'changed' });
        const none = diffBetween(events, 5, 5);
        expect(none.counts).toEqual({ files: 0, tools: 0, state: 0, decisions: 0 });
        expect(diffSnapshots(buildSnapshot(events, 7), buildSnapshot(events, 2)).files.every((row) => row.change === 'removed')).toBe(true);
    });
});

describe('checkpoints', () => {
    it('finds an explicit sequence, then a tool call, then the closest earlier event', () => {
        expect(checkpointEventIndex({ step: 0, state: { seq: 8 }, createdAt: '' }, events)).toBe(7);
        expect(checkpointEventIndex({ step: 0, state: { toolCallId: 't1' }, createdAt: '' }, events)).toBe(2);
        expect(checkpointEventIndex({ step: 0, state: {}, createdAt: '2026-01-01T10:00:04.500Z' }, events)).toBe(3);
        expect(checkpointEventIndex({ step: 0, state: {}, createdAt: 'not a time' }, events)).toBe(0);
        expect(checkpointEventIndex({ step: 0, state: {}, createdAt: '' }, [])).toBeNull();
    });
});

describe('annotations', () => {
    it('keeps valid local bookmarks and ignores corrupt values', () => {
        const list = [{ id: 'a1', index: 4, eventId: 'e-5', label: 'Tool done', note: 'look here', createdAt: '2026-01-01T10:00:00.000Z' }];
        expect(parseAnnotations(serializeAnnotations(list))).toEqual(list);
        expect(parseAnnotations('{')).toEqual([]);
        expect(parseAnnotations('{"not":"a list"}')).toEqual([]);
        expect(parseAnnotations('[{"index":-1},{"index":2,"label":"B"}]')).toEqual([{ id: 'a-2', index: 2, eventId: '', label: 'B', note: '', createdAt: '' }]);
    });
});

describe('repro bundle', () => {
    it('exports task, policy, events and the selected artifacts without inventing data', () => {
        const checkpoints = [{ id: 'c1', jobId: job.id, step: 1, state: { hash: 'def456' }, createdAt: '2026-01-01T10:00:03.000Z' }];
        const annotations = [{ id: 'a1', index: 4, eventId: 'e-5', label: 'Tool done', note: 'look here', createdAt: '2026-01-01T10:00:00.000Z' }];
        const bundle = buildReproBundle({ job, policy: { baseBranch: 'main' }, events, lastSeq: 12, checkpoints, annotations, from: 2, to: 7 }, '2026-01-02T00:00:00.000Z');
        expect(bundle).toMatchObject({
            format: 'agent-platform.repro',
            version: 1,
            exportedAt: '2026-01-02T00:00:00.000Z',
            task: 'Fix the failing test',
            policy: { baseBranch: 'main' },
            eventsMeta: { loaded: 8, firstSeq: 1, lastSeq: 12, truncated: false },
        });
        expect(bundle.artifacts.from?.seq).toBe(3);
        expect(bundle.artifacts.to?.seq).toBe(8);
        expect(bundle.artifacts.diff.counts.files).toBe(2);
        expect(bundle.checkpoints).toEqual(checkpoints);
        expect(bundle.annotations).toEqual(annotations);
        expect(JSON.parse(JSON.stringify(bundle))).toEqual(bundle);
    });

    it('flags a tail-only export and never fabricates a missing task or policy', () => {
        const tail = events.slice(3);
        const bundle = buildReproBundle({ job, policy: null, events: tail, lastSeq: 12, checkpoints: [], annotations: [], from: 0, to: tail.length - 1 }, '2026-01-02T00:00:00.000Z');
        expect(bundle.task).toBeNull();
        expect(bundle.policy).toBeNull();
        expect(bundle.eventsMeta).toMatchObject({ firstSeq: 4, truncated: true });
        expect(bundle.artifacts.diff.counts).toEqual({ files: 2, tools: 1, state: 1, decisions: 1 });
    });

    it('writes replay instructions that state the limits instead of promising a cassette', () => {
        const script = replayInstructions({ jobId: job.id, bundleName: 'run.repro.json', apiBaseUrl: 'http://localhost:9005', checkpointsSupported: false, deterministicClock: false });
        expect(script).toContain(`AGENT_REPLAY_JOB_ID='${job.id}'`);
        expect(script).toContain("AGENT_REPLAY_CASSETTE=\"$AGENT_REPLAY_BUNDLE\"");
        expect(script).toContain('http://localhost:9005/agent-jobs/replay');
        expect(script).toContain('deterministicClock: no');
        expect(script).toContain('not by this worker');
    });
});
