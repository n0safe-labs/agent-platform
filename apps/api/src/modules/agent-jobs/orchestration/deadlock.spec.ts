import { describe, expect, it } from 'vitest';
import { detectDeadlock, findDeadlock } from './deadlock';

describe('detectDeadlock', () => {
    it('returns null for empty and acyclic graphs', () => {
        expect(detectDeadlock([])).toBeNull();
        expect(
            detectDeadlock([
                { from: 'child', to: 'parent' },
                { from: 'sibling', to: 'parent' },
                { from: 'parent', to: 'root' },
            ]),
        ).toBeNull();
    });

    it('reports a two-node circular wait with an explanation', () => {
        const report = detectDeadlock([
            { from: 'a', to: 'b' },
            { from: 'b', to: 'a' },
        ]);
        expect(report?.cycle).toEqual(['a', 'b', 'a']);
        expect(report?.explanation).toBe('Circular wait: a waits on b; b waits on a.');
        expect(report?.edges).toEqual([
            { from: 'a', to: 'b', kind: 'wait' },
            { from: 'b', to: 'a', kind: 'wait' },
        ]);
    });

    it('reports a self wait', () => {
        const report = detectDeadlock([{ from: 'job-1', to: 'job-1', kind: 'lease' }]);
        expect(report?.cycle).toEqual(['job-1', 'job-1']);
        expect(report?.explanation).toBe('Circular wait: job-1 is waiting on itself.');
    });

    it('returns a canonical cycle regardless of edge order', () => {
        const shuffled = detectDeadlock([
            { from: 'b', to: 'c' },
            { from: 'c', to: 'a' },
            { from: 'a', to: 'b' },
        ]);
        expect(shuffled?.cycle).toEqual(['a', 'b', 'c', 'a']);
        expect(detectDeadlock([{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }])).toEqual(shuffled);
    });

    it('includes edge kinds in the explanation', () => {
        const report = detectDeadlock([
            { from: 'a', to: 'b', kind: 'lease' },
            { from: 'b', to: 'a', kind: 'parent' },
        ]);
        expect(report?.explanation).toBe('Circular wait: a waits on b (lease); b waits on a (parent).');
    });

    it('ignores duplicate edges and keeps the cycle stable', () => {
        const report = detectDeadlock([
            { from: 'a', to: 'b' },
            { from: 'a', to: 'b' },
            { from: 'b', to: 'a' },
        ]);
        expect(report?.cycle).toEqual(['a', 'b', 'a']);
        expect(report?.edges).toHaveLength(2);
    });

    it('finds a cycle that is not reachable from the first node', () => {
        const report = detectDeadlock([
            { from: 'a', to: 'b' },
            { from: 'c', to: 'd' },
            { from: 'd', to: 'c' },
        ]);
        expect(report?.cycle).toEqual(['c', 'd', 'c']);
    });

    it('exposes the find alias and validates edges', () => {
        expect(findDeadlock([])).toBeNull();
        expect(() => detectDeadlock([{ from: '', to: 'a' }])).toThrow(TypeError);
        expect(() => detectDeadlock([{ from: 'a', to: ' ' }])).toThrow(TypeError);
        expect(() => detectDeadlock('nope' as never)).toThrow(TypeError);
    });
});
