import { describe, expect, it } from 'vitest';
import { JOB_TABS, isJobTab, tabCount, tabForKey, tabFromSearch, tabSearch } from './job-tabs';

describe('job detail tabs', () => {
    it('keeps the run first, then the evidence lenses', () => {
        expect(JOB_TABS).toEqual(['session', 'changes', 'checks', 'logs', 'artifacts', 'cost', 'compare', 'details']);
        expect(JOB_TABS.map((tab) => isJobTab(tab))).toEqual([true, true, true, true, true, true, true, true]);
        expect(isJobTab('debug')).toBe(false);
    });

    it('reads the tab from URL state and falls back to Session', () => {
        expect(tabFromSearch({ tab: 'changes' })).toBe('changes');
        expect(tabFromSearch({ tab: 'nope' })).toBe('session');
        expect(tabFromSearch({})).toBe('session');
        expect(tabFromSearch(undefined)).toBe('session');
    });

    it('keeps old links working by mapping the removed tabs', () => {
        expect(tabFromSearch({ tab: 'overview' })).toBe('session');
        expect(tabFromSearch({ tab: 'flow' })).toBe('session');
        expect(tabFromSearch({ tab: 'files' })).toBe('changes');
        expect(tabFromSearch({ tab: 'toString' })).toBe('session');
    });

    it('keeps Session out of the URL but makes the other tabs shareable', () => {
        expect(tabSearch('session')).toEqual({});
        expect(tabSearch('logs')).toEqual({ tab: 'logs' });
    });

    it('maps 1-8 to tabs and ignores chords', () => {
        expect(tabForKey('1')).toBe('session');
        expect(tabForKey('8')).toBe('details');
        expect(tabForKey('9')).toBeNull();
        expect(tabForKey('3', true)).toBeNull();
        expect(tabForKey('3', false, true)).toBeNull();
        expect(tabForKey('a')).toBeNull();
    });

    it('only badges positive counts', () => {
        expect(tabCount(3)).toBe(3);
        expect(tabCount(0)).toBe('');
        expect(tabCount(undefined)).toBe('');
    });
});
