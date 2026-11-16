import { describe, expect, it } from 'vitest';
import { JOB_TABS, isJobTab, tabCount, tabForKey, tabFromSearch, tabSearch } from './job-tabs';

describe('job detail tabs', () => {
    it('keeps five ordered lenses', () => {
        expect(JOB_TABS).toEqual(['overview', 'flow', 'files', 'checks', 'logs']);
        expect(JOB_TABS.map((tab) => isJobTab(tab))).toEqual([true, true, true, true, true]);
        expect(isJobTab('debug')).toBe(false);
    });

    it('reads the tab from URL state and falls back to Overview', () => {
        expect(tabFromSearch({ tab: 'files' })).toBe('files');
        expect(tabFromSearch({ tab: 'nope' })).toBe('overview');
        expect(tabFromSearch({})).toBe('overview');
        expect(tabFromSearch(undefined)).toBe('overview');
    });

    it('keeps Overview out of the URL but makes the other tabs shareable', () => {
        expect(tabSearch('overview')).toEqual({});
        expect(tabSearch('logs')).toEqual({ tab: 'logs' });
    });

    it('maps 1-5 to tabs and ignores chords', () => {
        expect(tabForKey('1')).toBe('overview');
        expect(tabForKey('5')).toBe('logs');
        expect(tabForKey('6')).toBeNull();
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
