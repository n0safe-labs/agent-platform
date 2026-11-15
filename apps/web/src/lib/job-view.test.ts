import { describe, expect, it } from 'vitest';
import { buildSession, type JobEvent } from './session';
import { sessionToJson } from './session-export';
import { deriveActivity, deriveEffort, deriveFiles, derivePlan, diffStat, errorIndex, failureAction, filterByMode, headerChips, phaseOf, readsSummary, searchMatches, splitHighlight, stepProgress, toBlocks, validationProblems } from './job-view';

const event = (seq: number, type: string, payload: Record<string, unknown> | null = null, level = 'info', message: string | null = null) =>
    ({ id: `e${seq}`, seq, type, level, message, payload, createdAt: `2026-01-01T00:00:${String(seq).padStart(2, '0')}Z` }) as unknown as JobEvent;
const tool = (seq: number, id: string, name: string, input: unknown, done: Record<string, unknown> | null = {}) => [
    event(seq, 'agent.tool.started', { toolCallId: id, toolName: name, input: JSON.stringify(input) }),
    ...(done ? [event(seq + 1, 'agent.tool.completed', { toolCallId: id, ...done })] : []),
];

const events: JobEvent[] = [
    event(1, 'effort.assessed', { tier: 'standard', phases: ['verifier'], pinned: false, reasons: ['small change'] }),
    event(2, 'agent.turn.started', { turnId: 't' }),
    ...tool(3, 'a', 'read_file', { path: '/workspace/src/a.ts' }),
    ...tool(5, 'b', 'read_file', { path: 'src/b.ts' }),
    ...tool(7, 'c', 'grep', { pattern: 'x' }),
    ...tool(9, 'd', 'replace_in_file', { path: 'src/a.ts', old_text: 'one\ntwo', new_text: 'three' }),
    ...tool(11, 'e', 'run_command', { command: 'bun test' }, { output: 'exit code 1\nfail', isError: true }),
    ...tool(13, 'f', 'todo_write', { todos: [{ content: 'Do', status: 'completed' }, { content: 'Next', status: 'in_progress' }] }),
    ...tool(15, 'g', 'todo_write', { todos: [{ content: 'Do', status: 'completed' }, { content: 'Next', status: 'completed' }, { content: 'Last', status: 'pending' }] }),
    ...tool(17, 'h', 'read_file', { path: 'src/a.ts' }),
    event(19, 'agent.turn.delta', { content: 'All done with the Search term.' }),
    event(20, 'job.capability_decided', null, 'warn', 'Refused: more steps'),
    event(21, 'orchestrator.action', null, 'info', 'Orchestrator: hold'),
];
const session = buildSession(events, false);

describe('plan', () => {
    it('takes the latest todo list', () => {
        const plan = derivePlan(session);
        expect(plan).toMatchObject({ done: 2, total: 3, toolId: 'g' });
        expect(plan?.active).toBeNull();
    });
    it('is null with no plan', () => expect(derivePlan(buildSession([]))).toBeNull());
});

describe('files', () => {
    it('splits changed and read with counts and jump targets', () => {
        const files = deriveFiles(session);
        expect(files.changed).toEqual([expect.objectContaining({ path: 'src/a.ts', changes: 1, reads: 2, firstToolId: 'a', lastToolId: 'h' })]);
        expect(files.read.map((file) => file.path)).toEqual(['src/b.ts']);
    });
    it('ignores failed calls', () => {
        const failed = buildSession([event(1, 'agent.turn.started'), ...tool(2, 'x', 'write_file', { path: 'z.ts', content: 'a' }, { isError: true })]);
        expect(deriveFiles(failed).changed).toEqual([]);
    });
    it('counts diff lines', () => {
        const part = session.items.find((item) => item.kind === 'tool' && item.tool.id === 'd');
        expect(part?.kind === 'tool' && diffStat(part.tool)).toEqual({ additions: 1, deletions: 2 });
    });
});

describe('phases and effort', () => {
    it('recognises phase events and leaves errors alone', () => {
        expect(phaseOf({ type: 'effort.assessed', level: 'info', payload: { tier: 'thorough' }, message: null })?.label).toBe('Effort assessed: thorough');
        expect(phaseOf({ type: 'job.capability_decided', level: 'warn', payload: null, message: 'Refused: x' })?.label).toBe('Capability refused');
        expect(phaseOf({ type: 'agent.verifier.started', level: 'info', payload: null, message: null })?.label).toBe('Verifier');
        expect(phaseOf({ type: 'job.failed', level: 'error', payload: null, message: null })).toBeNull();
        expect(phaseOf({ type: 'job.cleaned', level: 'info', payload: null, message: null })).toBeNull();
    });
    it('reads the effort tier', () => {
        expect(deriveEffort(events)).toMatchObject({ tier: 'standard', phases: ['verifier'], reasons: ['small change'] });
        expect(deriveEffort([])).toBeNull();
    });
});

describe('errors and steps', () => {
    it('indexes failed calls in order', () => {
        expect(errorIndex(session.items).map((ref) => ref.domId)).toEqual(['tool-e']);
    });
    it('uses model calls when reported, else tool calls; indeterminate only without a cap while live', () => {
        expect(stepProgress({ usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, requests: 12 }, toolCount: 30 }, 60, true)).toMatchObject({ used: 12, max: 60, ratio: 0.2, basis: 'model calls', indeterminate: false });
        expect(stepProgress({ usage: null, toolCount: 30 }, null, true)).toMatchObject({ used: 30, max: null, ratio: null, indeterminate: true, basis: 'tool calls' });
        expect(stepProgress({ usage: null, toolCount: 30 }, undefined, false).indeterminate).toBe(false);
        expect(stepProgress({ usage: null, toolCount: 90 }, 60, true).ratio).toBe(1);
    });
});

describe('blocks', () => {
    it('groups consecutive read-only calls, separates writes, keeps others grouped', () => {
        const blocks = toBlocks(session.items);
        expect(blocks.map((block) => block.kind)).toEqual(['phase', 'reads', 'change', 'tools', 'reads', 'item', 'phase', 'item']);
        const reads = blocks[1];
        expect(reads.kind === 'reads' && reads.tools.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    });
    it('summarises reads', () => {
        const reads = toBlocks(session.items)[1];
        const summary = reads.kind === 'reads' ? readsSummary(reads.tools) : null;
        expect(summary).toEqual({ title: 'Looked at 2 files · 1 search', names: ['a.ts', 'b.ts'], more: 0 });
        expect(readsSummary([{ name: 'grep', input: '{}' }]).title).toBe('1 search');
    });
});

describe('filter and search', () => {
    it('filters by mode', () => {
        expect(filterByMode(session.items, 'errors')).toHaveLength(1);
        expect(filterByMode(session.items, 'tools').some((item) => item.kind === 'text')).toBe(false);
        expect(filterByMode(session.items, 'messages').some((item) => item.kind === 'tool')).toBe(false);
        expect(filterByMode(session.items, 'all')).toHaveLength(session.items.length);
    });
    it('finds matches by DOM id, case-insensitively, including tool input', () => {
        expect(searchMatches(session.items, 'search term')).toEqual([expect.stringMatching(/^item-m-/)]);
        expect(searchMatches(session.items, 'bun test')).toEqual(['tool-e']);
        expect(searchMatches(session.items, '  ')).toEqual([]);
    });
    it('splits text around matches', () => {
        expect(splitHighlight('Foo foo bar', 'foo')).toEqual([{ text: 'Foo', match: true }, { text: ' ', match: false }, { text: 'foo', match: true }, { text: ' bar', match: false }]);
        expect(splitHighlight('abc', '')).toEqual([{ text: 'abc', match: false }]);
        expect(splitHighlight('', 'a')).toEqual([]);
    });
});

describe('header, activity, outcome', () => {
    it('builds chips and hides what is unknown', () => {
        const chips = headerChips({ agentProvider: null, agentModel: null, attempts: 1, maxAttempts: 3 }, 'Solves issues', null);
        expect(chips.map((chip) => chip.id)).toEqual(['role']);
        const full = headerChips({ agentProvider: 'anthropic', agentModel: 'm', attempts: 2, maxAttempts: 3 }, 'Solves issues', deriveEffort(events));
        expect(full.map((chip) => chip.id)).toEqual(['role', 'model', 'effort', 'attempt']);
    });
    it('lists activity newest first', () => {
        expect(deriveActivity(events).map((entry) => entry.kind)).toEqual(['orchestrator', 'capability']);
    });
    it('groups problems', () => {
        const groups = validationProblems({ publication: 'skipped', publicationReason: 'no changes', extraPublications: [{ repository: 'a/b', error: 'boom' }] }, session);
        expect(groups.map((group) => group.title)).toEqual(['Publication', 'Tool calls']);
        expect(groups[0].items).toHaveLength(2);
        expect(validationProblems(null, { items: [], toolErrors: 0 })).toEqual([]);
    });
    it('suggests an action per failure kind', () => {
        expect(failureAction('artifact_rejected').primary).toBe('retry-note');
        expect(failureAction('publication_failure').primary).toBe('settings');
        expect(failureAction('whatever').primary).toBe('retry');
        expect(failureAction('agent_failure', true).primary).toBe('tell');
    });
});

describe('sessionToJson', () => {
    it('is valid JSON without tool output', () => {
        const parsed = JSON.parse(sessionToJson({ sourceRef: 'X-1', issueTitle: 't', state: 'SUCCEEDED', repositoryFullName: 'a/b' }, session));
        expect(parsed.job.sourceRef).toBe('X-1');
        expect(JSON.stringify(parsed)).not.toContain('exit code 1');
    });
});
