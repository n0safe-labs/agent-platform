import { describe, expect, it } from 'vitest';
import { diffCounts, diffLines, stepPath } from './job-diff';

const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 111..222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,3 +1,4 @@',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    '+const c = 4;',
    ' const d = 5;',
].join('\n');

describe('diff lines', () => {
    it('classifies headers, hunks, context and added/deleted lines', () => {
        const kinds = diffLines(patch).map((line) => line.kind);
        expect(kinds).toEqual(['meta', 'meta', 'meta', 'meta', 'hunk', 'context', 'del', 'add', 'add', 'context']);
    });

    it('treats +++/--- inside a hunk as content', () => {
        const tricky = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '--- still content', '+++ still content'].join('\n');
        expect(diffLines(tricky).map((line) => line.kind)).toEqual(['meta', 'meta', 'meta', 'hunk', 'del', 'add']);
    });

    it('counts only changed lines, never the file headers', () => {
        expect(diffCounts(diffLines(patch))).toEqual({ additions: 2, deletions: 1 });
        expect(diffCounts(diffLines('diff --git a/x b/x\n--- a/x\n+++ b/x\nBinary files a/x and b/x differ'))).toEqual({ additions: 0, deletions: 0 });
    });
});

describe('prev/next navigation', () => {
    const paths = ['a.ts', 'b.ts', 'c.ts'];
    it('moves without wrapping', () => {
        expect(stepPath(paths, 'a.ts', 1)).toBe('b.ts');
        expect(stepPath(paths, 'c.ts', 1)).toBeNull();
        expect(stepPath(paths, 'a.ts', -1)).toBeNull();
        expect(stepPath(paths, 'missing.ts', 1)).toBeNull();
    });
});
