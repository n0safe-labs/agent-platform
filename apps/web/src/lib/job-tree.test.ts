import { describe, expect, it } from 'vitest';
import { nestJobs } from './job-tree';

type Row = { id: string; parentJobId?: string | null };

const row = (id: string, parentJobId: string | null = null): Row => ({ id, parentJobId });

describe('job nesting', () => {
    it('places children after their parent, whatever the page order', () => {
        const rows = [row('child', 'parent'), row('parent'), row('other')];
        expect(nestJobs(rows).map((entry) => [entry.job.id, entry.depth])).toEqual([
            ['parent', 0],
            ['child', 1],
            ['other', 0],
        ]);
    });

    it('nests grandchildren and counts direct children', () => {
        const rows = [row('a'), row('b', 'a'), row('c', 'b'), row('d', 'a')];
        const tree = nestJobs(rows);
        expect(tree.map((entry) => [entry.job.id, entry.depth])).toEqual([
            ['a', 0],
            ['b', 1],
            ['c', 2],
            ['d', 1],
        ]);
        expect(tree[0]?.childCount).toBe(2);
        expect(tree[1]?.childCount).toBe(1);
    });

    it('hides descendants when a parent is collapsed', () => {
        const rows = [row('a'), row('b', 'a'), row('c', 'b'), row('d', 'a')];
        expect(nestJobs(rows, new Set(['a'])).map((entry) => entry.job.id)).toEqual(['a']);
        expect(nestJobs(rows, new Set(['b'])).map((entry) => entry.job.id)).toEqual(['a', 'b', 'd']);
    });

    it('keeps a child whose parent is off the page at the root, marked', () => {
        const tree = nestJobs([row('orphan', 'elsewhere'), row('root')]);
        expect(tree.map((entry) => [entry.job.id, entry.depth, entry.parentOutside])).toEqual([
            ['orphan', 0, true],
            ['root', 0, false],
        ]);
    });

    it('shows cycles instead of dropping their rows', () => {
        const rows = [row('a', 'b'), row('b', 'a')];
        expect(nestJobs(rows).map((entry) => entry.job.id)).toEqual(['a', 'b']);
    });
});
