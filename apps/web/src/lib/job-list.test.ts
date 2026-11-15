import { describe, expect, it } from 'vitest';
import { addSavedView, byRole, cancellable, describeSavedView, jobsToCsv, removeSavedView, retryable, toggleAll, toggleId, type JobListRow, type SavedView } from './job-list';

const row = (overrides: Partial<JobListRow> = {}): JobListRow => ({
    id: 'job-1',
    state: 'FAILED',
    role: 'issue_solver',
    repositoryFullName: 'acme/shop',
    sourceRef: 'acme/shop#7',
    issueTitle: 'Checkout crashes',
    agentProvider: 'anthropic',
    agentModel: 'claude',
    createdAt: '2026-01-02T03:04:05.000Z',
    durationMs: 61_000,
    failureKind: 'agent_failure',
    ...overrides,
});

const view = (id: string, name: string, overrides: Partial<SavedView> = {}): SavedView => ({
    id,
    name,
    state: '',
    repository: '',
    query: '',
    role: '',
    sort: 'createdAt',
    ...overrides,
});

describe('saved views', () => {
    it('adds newest first, replacing a view with the same name', () => {
        const first = view('1', 'Failed jobs', { state: 'FAILED' });
        const next = addSavedView([first], { name: 'Mine', state: 'RUNNING', repository: 'acme/shop', query: '', role: 'code_reviewer', sort: 'createdAt' }, '2');
        expect(next.map((entry) => entry.name)).toEqual(['Mine', 'Failed jobs']);
        const replaced = addSavedView(next, { name: 'Failed jobs', state: 'TIMED_OUT', repository: '', query: '', role: '', sort: 'updatedAt' }, '3');
        expect(replaced).toHaveLength(2);
        expect(replaced[0]).toMatchObject({ id: '3', name: 'Failed jobs', state: 'TIMED_OUT' });
    });

    it('ignores an empty name and removes by id', () => {
        const list = [view('1', 'One'), view('2', 'Two')];
        expect(addSavedView(list, { name: '   ', state: '', repository: '', query: '', role: '', sort: 'createdAt' })).toBe(list);
        expect(removeSavedView(list, '1').map((entry) => entry.id)).toEqual(['2']);
    });

    it('describes only the filters that narrow the table', () => {
        expect(describeSavedView({ state: 'FAILED', repository: '', query: '', role: '', sort: 'createdAt' })).toBe('Failed');
        expect(describeSavedView({ state: '', repository: 'acme/shop', query: 'flaky', role: 'code_reviewer', sort: 'updatedAt' })).toBe('“flaky” · acme/shop · Reviews pull requests · recently updated');
        expect(describeSavedView({ state: '', repository: '', query: '', role: '', sort: 'createdAt' })).toBe('everything, newest first');
    });
});

describe('role filter and eligibility', () => {
    it('narrows to the role only when one is chosen', () => {
        const rows = [row({ id: 'a', role: 'issue_solver' }), row({ id: 'b', role: 'code_reviewer' })];
        expect(byRole(rows, '').map((entry) => entry.id)).toEqual(['a', 'b']);
        expect(byRole(rows, 'code_reviewer').map((entry) => entry.id)).toEqual(['b']);
        expect(byRole(rows, 'qa_tester')).toEqual([]);
    });

    it('retries finishing jobs and cancels unfinished ones', () => {
        expect(['FAILED', 'TIMED_OUT', 'CANCELLED', 'SUCCEEDED'].every((state) => retryable(row({ state })))).toBe(true);
        expect(retryable(row({ state: 'RUNNING' }))).toBe(false);
        expect(['RUNNING', 'QUEUED', 'WAITING_FOR_INPUT'].every((state) => cancellable(row({ state })))).toBe(true);
        expect(cancellable(row({ state: 'FAILED' }))).toBe(false);
    });
});

describe('selection', () => {
    it('toggles one id and every shown id', () => {
        expect(toggleId(['a'], 'b')).toEqual(['a', 'b']);
        expect(toggleId(['a', 'b'], 'a')).toEqual(['b']);

        expect(toggleAll([], ['a', 'b'])).toEqual(['a', 'b']);
        expect(toggleAll(['a', 'b', 'c'], ['a', 'b'])).toEqual(['c']);
        expect(toggleAll(['c'], ['a', 'b'])).toEqual(['c', 'a', 'b']);
    });
});

describe('csv export', () => {
    it('writes a header and one line per job, in a stable column order', () => {
        const csv = jobsToCsv([row()]);
        const lines = csv.split('\n');
        expect(lines[0]).toBe('id,state,repository,issue,role,provider,model,created,duration_ms,failure_kind');
        expect(lines[1]).toBe('job-1,FAILED,acme/shop,acme/shop#7,issue_solver,anthropic,claude,2026-01-02T03:04:05.000Z,61000,agent_failure');
        expect(jobsToCsv([])).toBe('id,state,repository,issue,role,provider,model,created,duration_ms,failure_kind');
    });

    it('quotes commas, quotes and newlines, leaves gaps empty, and defuses formulas', () => {
        const csv = jobsToCsv([row({ sourceRef: 'a,b"c', repositoryFullName: 'line\nbreak', failureKind: null, durationMs: null })]);
        expect(csv.split('\n').slice(1).join('\n')).toBe('job-1,FAILED,"line\nbreak","a,b""c",issue_solver,anthropic,claude,2026-01-02T03:04:05.000Z,,');
        expect(jobsToCsv([row({ sourceRef: '=HYPERLINK("x")' })]).split('\n')[1]).toContain(`"'=HYPERLINK(""x"")"`);
        expect(jobsToCsv([row({ sourceRef: '-1' })]).split('\n')[1]).toContain(",'-1,");
    });
});
