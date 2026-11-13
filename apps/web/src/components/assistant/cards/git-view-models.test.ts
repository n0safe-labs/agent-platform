import { describe, expect, it } from 'vitest';
import { branchPath, canDecide, checksHeadline, checksMeta, diffShare, distinctProjects, filesChanged, firstLine, inboxMeta, limitLabels, limitRows, mergeableMeta, prStateMeta, projectRow, projectUseText, proposalDetails, proposalKind, proposalMeta, releaseReviewMessage, releaseTitle, reviewMessage, shortSha, sortChecks, statTiles, testMessage } from './git-view-models';

describe('projects card', () => {
    it('shows each distinct string once', () => {
        const row = projectRow({ label: 'N0SAFE/deployer', scope: 'N0SAFE/deployer', platform: 'github', repository: 'N0SAFE/deployer', note: 'Work project and code repository' });
        expect(row).toEqual({ label: 'N0SAFE/deployer', platform: 'github', scope: null, repository: null, note: 'Work project and code repository' });
    });
    it('keeps a scope or repository that differs and drops a note that repeats them', () => {
        const row = projectRow({ label: 'Deployer', scope: 'github:N0SAFE', platform: 'github', repository: 'N0SAFE/deployer', note: ' n0safe/DEPLOYER ' });
        expect(row.scope).toBe('github:N0SAFE');
        expect(row.repository).toBe('N0SAFE/deployer');
        expect(row.note).toBeNull();
        expect(projectRow({ label: 'a', scope: '', platform: null, repository: null, note: null })).toMatchObject({ scope: null, repository: null, note: null });
    });
    it('drops repeated projects', () => {
        const items = [{ label: 'a/b', platform: 'github' }, { label: 'A/B', platform: 'github' }, { label: 'a/b', platform: 'gitlab' }];
        expect(distinctProjects(items)).toHaveLength(2);
    });
    it('limits to five rows with a count of the rest', () => {
        const ten = Array.from({ length: 10 }, (_, i) => i);
        expect(limitRows(ten, false)).toEqual({ shown: [0, 1, 2, 3, 4], hidden: 5 });
        expect(limitRows(ten, true)).toEqual({ shown: ten, hidden: 0 });
        expect(limitRows([1, 2], false)).toEqual({ shown: [1, 2], hidden: 0 });
    });
    it('uses owner/name for the composer', () => {
        expect(projectUseText({ label: 'Deployer', repository: 'N0SAFE/deployer' })).toBe('N0SAFE/deployer');
        expect(projectUseText({ label: ' N0SAFE/deployer ', repository: null })).toBe('N0SAFE/deployer');
        expect(projectUseText({ label: 'shop', repository: 'not a repo' })).toBe('shop');
    });
});

describe('pull request cards', () => {
    it('badges the state, a draft only while open', () => {
        expect(prStateMeta('open', false)).toMatchObject({ kind: 'open', tone: 'ok' });
        expect(prStateMeta('open', true)).toMatchObject({ kind: 'draft', label: 'Draft' });
        expect(prStateMeta('merged', true).kind).toBe('merged');
        expect(prStateMeta('closed', false)).toMatchObject({ kind: 'closed', tone: 'err' });
    });
    it('maps checks to a dot, none to nothing', () => {
        expect(checksMeta('success')?.tone).toBe('ok');
        expect(checksMeta('failure')?.tone).toBe('err');
        expect(checksMeta('pending')?.tone).toBe('warn');
        expect(checksMeta('none')).toBeNull();
        expect(checksMeta(null)).toBeNull();
    });
    it('shows three labels and counts the rest', () => {
        expect(limitLabels(['a', 'b', 'c', 'd', 'e', 'a'])).toEqual({ shown: ['a', 'b', 'c'], more: 2 });
        expect(limitLabels([])).toEqual({ shown: [], more: 0 });
    });
    it('writes ready-made messages and branch paths', () => {
        expect(reviewMessage('N0SAFE/deployer', 112)).toBe('Review N0SAFE/deployer#112');
        expect(testMessage('N0SAFE/deployer', 112)).toBe('Test N0SAFE/deployer#112');
        expect(branchPath('feat/x', 'main')).toBe('feat/x → main');
        expect(branchPath('', 'main')).toBe('? → main');
    });
    it('shares additions and deletions', () => {
        expect(diffShare(30, 10)).toEqual({ add: 30, del: 10, addPct: 75, delPct: 25 });
        expect(diffShare(0, 0)).toEqual({ add: 0, del: 0, addPct: 0, delPct: 0 });
        expect(diffShare(null, 3)).toBeNull();
        expect(filesChanged(1)).toBe('1 file changed');
        expect(filesChanged(4)).toBe('4 files changed');
        expect(filesChanged(null)).toBe('');
    });
    it('badges mergeability', () => {
        expect(mergeableMeta(true).tone).toBe('ok');
        expect(mergeableMeta(false).tone).toBe('err');
        expect(mergeableMeta(null).tone).toBe('plain');
    });
});

describe('commits and releases', () => {
    it('shortens a sha and keeps the subject', () => {
        expect(shortSha('0123456789abcdef')).toBe('0123456');
        expect(firstLine('fix: a bug\n\nlong body')).toBe('fix: a bug');
        expect(firstLine('')).toBe('');
    });
    it('names a release by its tag when the name adds nothing', () => {
        expect(releaseTitle({ tag: 'v1.2.0', name: 'v1.2.0' })).toEqual({ tag: 'v1.2.0', name: null });
        expect(releaseTitle({ tag: 'v1.2.0', name: 'Spring' })).toEqual({ tag: 'v1.2.0', name: 'Spring' });
        expect(releaseReviewMessage('a/b', 'v1.2.0')).toBe('Review the release v1.2.0 of a/b');
    });
});

describe('checks card', () => {
    it('puts failing checks first and keeps the order inside a group', () => {
        const sorted = sortChecks([{ name: 'a', status: 'success' }, { name: 'b', status: 'failure' }, { name: 'c', status: 'skipped' }, { name: 'd', status: 'pending' }, { name: 'e', status: 'failure' }]);
        expect(sorted.map((item) => item.name)).toEqual(['b', 'e', 'd', 'a', 'c']);
    });
    it('words the overall state', () => {
        const items = [{ status: 'failure' }, { status: 'success' }, { status: 'pending' }];
        expect(checksHeadline('failure', items)).toEqual({ label: '1 of 3 failing', tone: 'err' });
        expect(checksHeadline('pending', items).label).toBe('1 still running');
        expect(checksHeadline('success', [{ status: 'success' }]).label).toBe('All 1 passed');
        expect(checksHeadline('none', []).tone).toBe('plain');
    });
});

describe('inbox, stats and proposal', () => {
    it('labels inbox kinds with a fallback', () => {
        expect(inboxMeta('repository_access').label).toBe('Repository access');
        expect(inboxMeta('weird').kind).toBe('capability');
    });
    it('tidies stat tiles', () => {
        expect(statTiles([{ label: ' Jobs ', value: '12', hint: ' today ' }, { label: 'Open', value: '', hint: '' }, { label: '', value: '', hint: null }])).toEqual([
            { label: 'Jobs', value: '12', hint: 'today' },
            { label: 'Open', value: '—', hint: null },
        ]);
    });
    it('reads the proposal state', () => {
        expect(proposalMeta('confirmed').tone).toBe('ok');
        expect(proposalMeta('failed').tone).toBe('err');
        expect(proposalMeta('cancelled').tone).toBe('plain');
        expect(proposalMeta('???').status).toBe('pending');
        expect(proposalKind('Review')).toBe('review');
        expect(proposalKind('x')).toBe('other');
    });
    it('only decides while pending and idle', () => {
        expect(canDecide('pending', false)).toBe(true);
        expect(canDecide('pending', true)).toBe(false);
        expect(canDecide('confirmed', false)).toBe(false);
    });
    it('leaves out empty details', () => {
        expect(proposalDetails([{ label: 'PR', value: '#1' }, { label: '', value: 'x' }, { label: 'Env', value: ' ' }])).toEqual([{ label: 'PR', value: '#1' }]);
    });
});
