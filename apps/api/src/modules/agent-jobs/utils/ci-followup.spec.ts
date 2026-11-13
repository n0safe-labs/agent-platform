import { describe, expect, it } from 'vitest';
import { CI_DEBOUNCE_MS, branchOwner, decideFollowUp, hasActiveJob, isAgentBranch, prNumberFromUrl, renderFollowUpPrompt, renderGaveUpComment, roundsUsed, type ChainJob, type GateInput } from './ci-followup';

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

    it('says who stopped, after how many rounds, and what still fails', () => {
        const text = renderGaveUpComment({ botName: 'Atlas', max: 2, failing: [{ name: 'lint', summary: 'unused import' }] });
        expect(text).toContain('Atlas stopped after 2 follow-up rounds');
        expect(text).toContain('- lint: unused import');
        expect(renderGaveUpComment({ botName: 'Atlas', max: 1, failing: [] })).toContain('1 follow-up round:');
    });
});
