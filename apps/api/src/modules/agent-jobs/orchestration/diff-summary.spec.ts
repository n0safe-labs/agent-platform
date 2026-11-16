import { describe, expect, it } from 'vitest';
import { filePatch, parseDiffSummary } from './diff-summary';

const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 111..222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +1,2 @@',
    '-old',
    '+new',
    '+more',
    'diff --git a/logo.png b/logo.png',
    'new file mode 100644',
    'index 000..333',
    'Binary files /dev/null and b/logo.png differ',
].join('\n');

describe('parseDiffSummary', () => {
    it('counts lines and flags binaries', () => {
        expect(parseDiffSummary(patch)).toEqual({
            files: [
                { path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1, binary: false },
                { path: 'logo.png', status: 'binary', additions: 0, deletions: 0, binary: true },
            ],
            total: 2,
            additions: 2,
            deletions: 1,
            truncated: false,
        });
    });

    it('keeps the truncation flag and caps the list', () => {
        const summary = parseDiffSummary(patch, true, 1);
        expect(summary.files).toHaveLength(1);
        expect(summary.truncated).toBe(true);
    });
});

describe('filePatch', () => {
    it('returns only the requested chunk', () => {
        expect(filePatch(patch, 'src/a.ts')).toContain('+more');
        expect(filePatch(patch, 'src/a.ts')).not.toContain('logo.png');
        expect(filePatch(patch, 'missing.ts')).toBeNull();
    });
});
