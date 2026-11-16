import { describe, expect, it } from 'vitest';
import { CI_DEBOUNCE_MS, branchOwner, bulkTriageOrder, decideAutoTriage, decideFollowUp, decideInvestigation, hasActiveJob, isAgentBranch, prNumberFromUrl, renderFollowUpPrompt, renderGaveUpComment, renderInvestigationPrompt, renderTriagePrompt, roundsUsed, triageRevisionKey, type AutoTriageGateInput, type ChainJob, type GateInput, type InvestigationGateInput } from './ci-followup';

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
