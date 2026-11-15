import { describe, expect, it } from 'vitest';
import { addSavedFilter, describeSavedFilter, removeSavedFilter, type SavedJobFilter } from './job-filters';

const filter = (name: string, id = name): SavedJobFilter => ({ id, name, state: '', repository: '', query: '', sort: 'createdAt' });

describe('saved job filters', () => {
    it('adds newest first and replaces a preset with the same name', () => {
        expect(addSavedFilter([], { name: ' Mine ', state: 'FAILED', repository: 'acme/shop', query: 'checkout', sort: 'updatedAt' }, '1')).toEqual([
            { id: '1', name: 'Mine', state: 'FAILED', repository: 'acme/shop', query: 'checkout', sort: 'updatedAt' },
        ]);
        const replaced = addSavedFilter([filter('Mine', 'old')], { name: 'Mine', state: '', repository: '', query: '', sort: 'createdAt' }, 'new');
        expect(replaced.map((entry) => entry.id)).toEqual(['new']);
    });

    it('ignores an empty name and removes by id', () => {
        expect(addSavedFilter([], { name: '   ', state: '', repository: '', query: '', sort: 'createdAt' })).toEqual([]);
        expect(removeSavedFilter([filter('a'), filter('b')], 'a').map((entry) => entry.name)).toEqual(['b']);
    });

    it('describes what a preset shows', () => {
        expect(describeSavedFilter({ id: '1', name: 'x', state: 'FAILED', repository: 'acme/shop', query: 'checkout', sort: 'updatedAt' })).toBe('“checkout” · FAILED · acme/shop · recently updated');
        expect(describeSavedFilter(filter('x'))).toBe('newest');
    });
});
