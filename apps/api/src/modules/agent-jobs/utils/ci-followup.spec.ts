import { describe, expect, it } from 'vitest';
import {
    CI_DEBOUNCE_MS,
    addToMergeQueue,
    autoAssignJobKey,
    branchOwner,
    bulkTriageOrder,
    conflictJobKey,
    decideAutoAssign,
    decideAutoTriage,
    decideConflictResolution,
    decideFollowUp,
    decideInvestigation,
    decideQueueHead,
    deriveLifecycle,
    hasActiveJob,
    isAgentBranch,
    mergeQueueEntryStatus,
    moveInMergeQueue,
    normalizeMergeQueue,
    prNumberFromUrl,
    removeFromMergeQueue,
    renderAutoAssignPrompt,
    renderConflictPrompt,
    renderFollowUpPrompt,
    renderGaveUpComment,
    renderInvestigationPrompt,
    renderTriagePrompt,
    reviewSlaRows,
    roundsUsed,
    triageRevisionKey,
    type AutoAssignGateInput,
    type AutoTriageGateInput,
    type ChainJob,
    type GateInput,
    type InvestigationGateInput,
} from './ci-followup';

const job = (over: Partial<ChainJob> = {}): ChainJob => ({ id: 'j', trigger: 'mention', state: 'SUCCEEDED', ...over });
const NOW = 1_000_000_000;
const base: GateInput = { branch: 'agent/issue-7/abc', conclusion: 'failure', enabled: true, maxRounds: 2, prOpen: true, chain: [job()], now: NOW };

describe('decideFollowUp', () => {
    it.each<[string, Partial<GateInput>, string]>([
        ['not an agent branch', { branch: 'feature/x' }, 'not_agent_branch'],
        ['a successful run', { conclusion: 'success' }, 'not_failure'],
        ['a cancelled run', { conclusion: 'cancelled' }, 'not_failure'],
        ['the setting off', { enabled: false }, 'disabled'],
        ['a closed pull request', { prOpen: false }, 'pr_closed'],
        ['an active job in the chain', { chain: [job(), job({ id: 'k', trigger: 'ci_fix', state: 'RUNNING' })] }, 'job_active'],
        ['a waiting job in the chain', { chain: [job({ state: 'WAITING_FOR_INPUT' })] }, 'job_active'],
        ['rounds used up', { chain: [job(), job({ trigger: 'ci_fix' }), job({ trigger: 'ci_fix' })] }, 'rounds_exhausted'],
        ['a follow-up that just started', { lastStartedAt: NOW - CI_DEBOUNCE_MS + 1 }, 'debounced'],
    ])('skips for %s', (_name, over, code) => {
        expect(decideFollowUp({ ...base, ...over })).toMatchObject({ action: 'skip', code });
    });

    it.each(['failure', 'timed_out'])('starts round 1 on a %s', (conclusion) => {
        expect(decideFollowUp({ ...base, conclusion })).toEqual({ action: 'start', round: 1, max: 2 });
    });

    it('counts rounds already spent and lets the debounce window pass', () => {
        const chain = [job(), job({ trigger: 'ci_fix' })];
        expect(decideFollowUp({ ...base, chain, lastStartedAt: NOW - CI_DEBOUNCE_MS })).toEqual({ action: 'start', round: 2, max: 2 });
    });

    it('checks the gates in order: the setting before the pull request, activity before the round limit', () => {
        expect(decideFollowUp({ ...base, enabled: false, prOpen: false })).toMatchObject({ code: 'disabled' });
        const chain = [job({ trigger: 'ci_fix', state: 'QUEUED' }), job({ trigger: 'ci_fix' })];
        expect(decideFollowUp({ ...base, chain })).toMatchObject({ code: 'job_active' });
    });
});

describe('decideInvestigation', () => {
    const investigation: InvestigationGateInput = { branch: 'main', defaultBranch: 'main', conclusion: 'failure', enabled: true, active: false, today: 0, maxPerDay: 3 };

    it.each<[string, Partial<InvestigationGateInput>, string]>([
        ['an agent branch, even if it looks like the default branch', { branch: 'agent/issue-7/x', defaultBranch: 'agent/issue-7/x' }, 'agent_branch'],
        ['a feature branch', { branch: 'feature/x' }, 'not_default_branch'],
        ['a run that says no default branch', { defaultBranch: null }, 'not_default_branch'],
        ['a successful run', { conclusion: 'success' }, 'not_failure'],
        ['a cancelled run', { conclusion: 'cancelled' }, 'not_failure'],
        ['the setting off', { enabled: false }, 'disabled'],
        ['a matching investigation already active', { active: true }, 'already_running'],
        ['the daily cap reached', { today: 3 }, 'daily_cap'],
    ])('skips for %s', (_name, over, code) => {
        expect(decideInvestigation({ ...investigation, ...over })).toMatchObject({ action: 'skip', code });
    });

    it.each(['failure', 'timed_out'])('starts on a %s on the default branch', (conclusion) => {
        expect(decideInvestigation({ ...investigation, conclusion })).toEqual({ action: 'start' });
    });

    it('lets the last allowed investigation start and checks branches before the cap', () => {
        expect(decideInvestigation({ ...investigation, today: 2 })).toEqual({ action: 'start' });
        expect(decideInvestigation({ ...investigation, branch: 'agent/x', today: 3 })).toMatchObject({ code: 'agent_branch' });
    });
});

describe('chain helpers', () => {
    it('counts only ci_fix jobs as rounds and detects active ones', () => {
        const chain = [job(), job({ trigger: 'sub_agent' }), job({ trigger: 'ci_fix' })];
        expect(roundsUsed(chain)).toBe(1);
        expect(hasActiveJob(chain)).toBe(false);
        expect(hasActiveJob([...chain, job({ state: 'QUEUED' })])).toBe(true);
    });

    it('picks the newest job that recorded the branch, else the root', () => {
        const root = job({ id: 'root', branchName: 'agent/a', createdAt: new Date(1) });
        const fix = job({ id: 'fix', trigger: 'ci_fix', branchName: 'agent/a', createdAt: new Date(2) });
        const empty = job({ id: 'empty', trigger: 'ci_fix', createdAt: new Date(3) });
        expect(branchOwner([root, fix, empty], 'agent/a', root).id).toBe('fix');
        expect(branchOwner([root, empty], 'agent/other', root).id).toBe('root');
    });

    it('recognises agent branches and reads pull request numbers from their addresses', () => {
        expect(isAgentBranch('agent/issue-1/x')).toBe(true);
        expect(isAgentBranch('main')).toBe(false);
        expect(isAgentBranch(undefined)).toBe(false);
        expect(prNumberFromUrl('https://github.com/acme/app/pull/12')).toBe(12);
        expect(prNumberFromUrl('https://gitlab.com/a/b/-/merge_requests/3/')).toBe(3);
        expect(prNumberFromUrl(null)).toBeNull();
        expect(prNumberFromUrl('https://example.test/none')).toBeNull();
    });
});

describe('rendering', () => {
    it('lists the failing checks with their summaries and the instructions, round and limit', () => {
        const text = renderFollowUpPrompt({
            failing: [{ name: 'test (node 22)', summary: 'FAIL src/a.spec.ts\n  expected 1 to be 2', url: 'https://ci/1' }, { name: 'lint' }],
            round: 2,
            max: 3,
            branch: 'agent/issue-7/abc',
            headSha: '0123456789abcdef',
            runUrl: 'https://ci/run',
        });
        expect(text).toContain('round 2 of 3');
        expect(text).toContain('- test (node 22): FAIL src/a.spec.ts expected 1 to be 2 (https://ci/1)');
        expect(text).toContain('- lint');
        expect(text).toContain('0123456789ab');
        expect(text).toContain('smallest change');
        expect(text).toContain('Do not change unrelated files');
        expect(text).toContain('Run the checks you can run');
    });

    it('still gives a task when no check could be named, and bounds a long list', () => {
        expect(renderFollowUpPrompt({ failing: [], round: 1, max: 2, branch: 'agent/x', headSha: 'abc', runUrl: 'https://ci/run' })).toContain('failed without naming a failing step (https://ci/run)');
        const many = Array.from({ length: 20 }, (_, index) => ({ name: `c${index}` }));
        expect(renderFollowUpPrompt({ failing: many, round: 1, max: 2, branch: 'agent/x', headSha: 'abc' })).toContain('and 5 more');
    });

    it('tells an investigator which run failed, its attempt and the commit', () => {
        const text = renderInvestigationPrompt({ name: 'CI', attempt: 2, conclusion: 'failure', branch: 'main', headSha: '0123456789abcdef', runUrl: 'https://ci/run/9' });
        expect(text).toContain('CI failed (attempt 2) on the default branch main');
        expect(text).toContain('commit 0123456789ab');
        expect(text).toContain('Run: https://ci/run/9');
        expect(text).toContain('Do not modify the repository');
    });

    it('says who stopped, after how many rounds, and what still fails', () => {
        const text = renderGaveUpComment({ botName: 'Atlas', max: 2, failing: [{ name: 'lint', summary: 'unused import' }] });
        expect(text).toContain('Atlas stopped after 2 follow-up rounds');
        expect(text).toContain('- lint: unused import');
        expect(renderGaveUpComment({ botName: 'Atlas', max: 1, failing: [] })).toContain('1 follow-up round:');
    });
});

describe('decideAutoTriage', () => {
    const base: AutoTriageGateInput = {
        enabled: true,
        action: 'opened',
        isPullRequest: false,
        botAuthor: false,
        labels: [],
        requiredLabels: [],
        revision: '2026-01-01T00:00:00Z',
        alreadyTriaged: false,
        today: 0,
        maxPerDay: 10,
    };

    it.each<[string, Partial<AutoTriageGateInput>, string]>([
        ['a pull request', { isPullRequest: true }, 'not_issue'],
        ['a closed issue', { action: 'closed' }, 'not_opened_or_edited'],
        ['the setting off', { enabled: false }, 'disabled'],
        ['a bot-authored issue', { botAuthor: true }, 'bot_author'],
        ['no matching label', { labels: ['docs'], requiredLabels: ['bug'] }, 'labels'],
        ['an unreadable revision', { revision: null }, 'no_revision'],
        ['a revision already triaged', { alreadyTriaged: true }, 'already_triaged'],
        ['the daily cap reached', { today: 10 }, 'daily_cap'],
    ])('skips for %s', (_name, over, code) => {
        expect(decideAutoTriage({ ...base, ...over })).toMatchObject({ action: 'skip', code });
    });

    it('starts on an opened issue and on an edited one', () => {
        expect(decideAutoTriage(base)).toEqual({ action: 'start', revision: '2026-01-01T00:00:00Z' });
        expect(decideAutoTriage({ ...base, action: 'edited' })).toMatchObject({ action: 'start' });
    });

    it('accepts any of the required labels', () => {
        expect(decideAutoTriage({ ...base, labels: ['question', 'bug'], requiredLabels: ['bug', 'incident'] })).toMatchObject({ action: 'start' });
    });

    it('lets the last allowed triage start and checks the revision before the cap', () => {
        expect(decideAutoTriage({ ...base, today: 9 })).toMatchObject({ action: 'start' });
        expect(decideAutoTriage({ ...base, today: 10, alreadyTriaged: true })).toMatchObject({ code: 'already_triaged' });
        expect(decideAutoTriage({ ...base, today: 10, enabled: false })).toMatchObject({ code: 'disabled' });
    });
});

describe('bulkTriageOrder', () => {
    it('keeps the selection order', () => {
        expect(bulkTriageOrder([{ number: 5 }, { number: 2 }, { number: 9 }]).map((issue) => issue.number)).toEqual([5, 2, 9]);
    });

    it('drops a repeated issue, keeping the first', () => {
        expect(bulkTriageOrder([{ number: 5 }, { number: 2 }, { number: 5 }]).map((issue) => issue.number)).toEqual([5, 2]);
    });

    it('builds one dedupe key per issue revision', () => {
        expect(triageRevisionKey('github', 'acme/app', 7, '2026-01-01T00:00:00Z')).toBe('triage:github:acme/app:7:2026-01-01T00:00:00Z');
        expect(triageRevisionKey('github', 'acme/app', 7, '2026-01-02T00:00:00Z')).not.toBe(triageRevisionKey('github', 'acme/app', 7, '2026-01-01T00:00:00Z'));
    });
});

describe('renderTriagePrompt', () => {
    it('asks for one strict block and no change to the repository', () => {
        const text = renderTriagePrompt({ repositoryFullName: 'acme/app', number: 7, title: 'Crash', url: 'https://github.com/acme/app/issues/7' });
        expect(text).toContain('Triage issue #7 "Crash" in acme/app');
        expect(text).toContain('<triage>');
        expect(text).toContain('priority: P0 | P1 | P2 | P3');
        expect(text).toContain('Do not modify the repository.');
    });
});

describe('conflict resolution', () => {
    it('starts only on a real conflict with a head commit', () => {
        expect(decideConflictResolution({ mergeable: false, headSha: 'abc123' })).toEqual({ action: 'start', headSha: 'abc123' });
        expect(decideConflictResolution({ mergeable: true, headSha: 'abc123' })).toMatchObject({ action: 'skip', code: 'not_conflicted' });
        expect(decideConflictResolution({ mergeable: null, headSha: 'abc123' })).toMatchObject({ action: 'skip', code: 'not_conflicted' });
        expect(decideConflictResolution({ mergeable: false, headSha: null })).toMatchObject({ action: 'skip', code: 'no_head_sha' });
    });

    it('deduplicates one job per repository, pull request and head commit', () => {
        expect(conflictJobKey('github', 'acme/app', 12, 'abc')).toBe('conflict:github:acme/app:12:abc');
        expect(conflictJobKey('github', 'acme/app', 12, 'abc')).toBe(conflictJobKey('github', 'acme/app', 12, 'abc'));
        expect(conflictJobKey('github', 'acme/app', 12, 'abc')).not.toBe(conflictJobKey('github', 'acme/app', 12, 'def'));
    });

    it('tells the solver what to resolve', () => {
        const text = renderConflictPrompt({ repositoryFullName: 'acme/app', number: 12, title: 'Feature', baseRef: 'main', headSha: 'abcdef1234567890' });
        expect(text).toContain('Resolve the merge conflicts on pull request #12 "Feature" in acme/app');
        expect(text).toContain('base branch main');
        expect(text).toContain('abcdef123456');
        expect(text).toContain('push to the same branch');
    });
});

describe('decideAutoAssign', () => {
    const base: AutoAssignGateInput = { label: 'hand-to-agent', action: 'labeled', appliedLabel: 'hand-to-agent', isPullRequest: false, botAuthor: false, assignee: 'atlas-bot', revision: '2026-01-01T00:00:00Z', alreadyStarted: false, today: 0, maxPerDay: 5 };

    it.each<[string, Partial<AutoAssignGateInput>, string]>([
        ['no label configured', { label: '' }, 'disabled'],
        ['a non-label action', { action: 'opened' }, 'not_labeled'],
        ['another label', { appliedLabel: 'bug' }, 'wrong_label'],
        ['a pull request', { isPullRequest: true }, 'not_issue'],
        ['a bot-authored issue', { botAuthor: true }, 'bot_author'],
        ['no assignable account', { assignee: null }, 'no_assignee'],
        ['no revision', { revision: null }, 'no_revision'],
        ['a revision already handed off', { alreadyStarted: true }, 'already_started'],
        ['the daily cap', { today: 5 }, 'daily_cap'],
    ])('skips for %s', (_name, over, code) => {
        expect(decideAutoAssign({ ...base, ...over })).toMatchObject({ action: 'skip', code });
    });

    it('assigns the bot and lets the last allowed job start', () => {
        expect(decideAutoAssign(base)).toEqual({ action: 'assign', revision: '2026-01-01T00:00:00Z', assignee: 'atlas-bot' });
        expect(decideAutoAssign({ ...base, today: 4 })).toMatchObject({ action: 'assign' });
    });

    it('keys one solve job per revision', () => {
        expect(autoAssignJobKey('github', 'acme/app', 7, '2026-01-01T00:00:00Z')).toBe('auto-assign:github:acme/app:7:2026-01-01T00:00:00Z');
        expect(autoAssignJobKey('github', 'acme/app', 7, '2026-01-02T00:00:00Z')).not.toBe(autoAssignJobKey('github', 'acme/app', 7, '2026-01-01T00:00:00Z'));
    });

    it('tells the solver the label handed it the issue', () => {
        expect(renderAutoAssignPrompt({ repositoryFullName: 'acme/app', number: 7, title: 'Crash' })).toContain('handed to you by its label');
    });
});

describe('merge queue', () => {
    it('normalizes, deduplicates and bounds the queue', () => {
        expect(normalizeMergeQueue(['3', 1, 3, 0, -2, 'x', 2])).toEqual([3, 1, 2]);
        expect(normalizeMergeQueue(Array.from({ length: 30 }, (_, index) => index + 1))).toHaveLength(20);
    });

    it('adds at the tail, removes by number and moves to an index', () => {
        expect(addToMergeQueue([3, 1], 2)).toEqual([3, 1, 2]);
        expect(removeFromMergeQueue([3, 1, 2], 1)).toEqual([3, 2]);
        expect(moveInMergeQueue([3, 1, 2], 2, 0)).toEqual([2, 3, 1]);
        expect(moveInMergeQueue([3, 1, 2], 3, 99)).toEqual([1, 2, 3]);
        expect(moveInMergeQueue([3, 1, 2], 9, 0)).toEqual([3, 1, 2]);
    });

    it('merges the head only when it can merge and its checks are green', () => {
        expect(decideQueueHead({ queue: [], mergeable: true, checks: 'success' })).toEqual({ action: 'empty' });
        expect(decideQueueHead({ queue: [4], mergeable: true, checks: 'success' })).toEqual({ action: 'merge', number: 4 });
        expect(decideQueueHead({ queue: [4], mergeable: true, checks: 'none' })).toEqual({ action: 'merge', number: 4 });
        expect(decideQueueHead({ queue: [4], mergeable: true, checks: 'pending' })).toMatchObject({ action: 'wait' });
        expect(decideQueueHead({ queue: [4], mergeable: null, checks: 'success' })).toMatchObject({ action: 'wait' });
        expect(decideQueueHead({ queue: [4], mergeable: false, checks: 'success' })).toMatchObject({ action: 'stop', reason: expect.stringContaining('conflicts') });
        expect(decideQueueHead({ queue: [4], mergeable: true, checks: 'failure' })).toMatchObject({ action: 'stop', reason: expect.stringContaining('checks failed') });
    });

    it('drops an already merged head and stops on a closed one', () => {
        expect(decideQueueHead({ queue: [4], mergeable: true, checks: 'success', state: 'merged' })).toMatchObject({ action: 'drop' });
        expect(decideQueueHead({ queue: [4], mergeable: true, checks: 'success', state: 'closed' })).toMatchObject({ action: 'stop' });
    });

    it('describes an entry for the dashboard', () => {
        expect(mergeQueueEntryStatus({ state: 'open', mergeable: true, checks: 'success' })).toBe('ready');
        expect(mergeQueueEntryStatus({ state: 'open', mergeable: false, checks: 'success' })).toBe('conflict');
        expect(mergeQueueEntryStatus({ state: 'open', mergeable: true, checks: 'failure' })).toBe('checks_failing');
        expect(mergeQueueEntryStatus({ state: 'open', mergeable: null, checks: 'pending' })).toBe('waiting');
        expect(mergeQueueEntryStatus({ state: 'merged', mergeable: null, checks: null })).toBe('merged');
    });
});

describe('review SLA', () => {
    const now = Date.UTC(2026, 0, 10, 12);
    const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000);

    it('keeps the newest review job per pull request and computes its age', () => {
        const rows = reviewSlaRows(
            [
                { number: 3, title: 'Old', jobId: 'old', createdAt: at(30) },
                { number: 3, title: 'New', jobId: 'new', createdAt: at(2) },
                { number: 4, title: null, jobId: 'only', createdAt: at(26) },
            ],
            24,
            now,
        );
        expect(rows.map((row) => [row.number, row.jobId, row.ageHours, row.overdue])).toEqual([
            [4, 'only', 26, true],
            [3, 'new', 2, false],
        ]);
    });

    it('is overdue strictly after the threshold and never negative', () => {
        expect(reviewSlaRows([{ number: 1, jobId: 'a', createdAt: at(24) }], 24, now)[0]).toMatchObject({ ageHours: 24, overdue: false });
        expect(reviewSlaRows([{ number: 1, jobId: 'a', createdAt: at(24.1) }], 24, now)[0]).toMatchObject({ overdue: true });
        expect(reviewSlaRows([{ number: 1, jobId: 'a', createdAt: new Date(now + 3_600_000) }], 24, now)[0]).toMatchObject({ ageHours: 0, overdue: false });
    });
});

describe('deriveLifecycle', () => {
    it('walks triage -> assigned -> job -> pull request -> merged', () => {
        const stages = deriveLifecycle({
            jobs: [
                { role: 'issue_triage', state: 'SUCCEEDED' },
                { role: 'issue_solver', state: 'SUCCEEDED', pullRequestUrl: 'https://github.com/acme/app/pull/12' },
            ],
            assigned: true,
            pullRequestState: 'merged',
        });
        expect(stages.map((stage) => [stage.id, stage.state])).toEqual([
            ['triage', 'done'],
            ['assigned', 'done'],
            ['job', 'done'],
            ['pull_request', 'done'],
            ['merged', 'done'],
        ]);
    });

    it('shows an unfinished job as active and no pull request as pending', () => {
        const stages = deriveLifecycle({ jobs: [{ role: 'issue_solver', state: 'RUNNING' }], assigned: false });
        expect(stages.map((stage) => stage.state)).toEqual(['pending', 'pending', 'active', 'pending', 'pending']);
    });

    it('treats a failed job as pending, not done', () => {
        const stages = deriveLifecycle({ jobs: [{ role: 'issue_solver', state: 'FAILED' }], assigned: true });
        expect(stages.find((stage) => stage.id === 'job')?.state).toBe('pending');
    });
});
