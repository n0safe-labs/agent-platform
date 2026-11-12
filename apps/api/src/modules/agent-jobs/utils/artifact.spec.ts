import { describe, expect, it } from 'vitest';
import { isPathInside, summarizeChanges, validateArtifact, validateArtifactPath } from './artifact';

describe('validateArtifactPath', () => {
    it('accepts repository-relative paths', () => {
        expect(validateArtifactPath('src/index.ts').ok).toBe(true);
        expect(validateArtifactPath('a/b/c/d.ts').ok).toBe(true);
    });

    it('rejects absolute, traversing and malformed paths', () => {
        expect(validateArtifactPath('/etc/passwd').ok).toBe(false);
        expect(validateArtifactPath('C:/Windows/system32').ok).toBe(false);
        expect(validateArtifactPath('../../etc/passwd').ok).toBe(false);
        expect(validateArtifactPath('src/../../escape.ts').ok).toBe(false);
        expect(validateArtifactPath('src//file.ts').ok).toBe(false);
        expect(validateArtifactPath('src\\file.ts').ok).toBe(false);
        expect(validateArtifactPath('with\0nul.ts').ok).toBe(false);
        expect(validateArtifactPath('').ok).toBe(false);
    });
});

describe('validateArtifact', () => {
    it('splits accepted from rejected entries', () => {
        const result = validateArtifact([
            { path: 'src/ok.ts', content: 'export const a = 1;' },
            { path: '../escape.ts', content: 'nope' },
            { path: 'src/ok.ts', content: 'duplicate' },
        ]);
        expect(result.accepted.map((f) => f.path)).toEqual(['src/ok.ts']);
        expect(result.rejected).toEqual([
            { path: '../escape.ts', reason: 'path traversal' },
            { path: 'src/ok.ts', reason: 'duplicate path' },
        ]);
    });
});

describe('isPathInside', () => {
    it('requires a strict descendant', () => {
        expect(isPathInside('/workspace', '/workspace/src/a.ts')).toBe(true);
        expect(isPathInside('/workspace', '/workspace')).toBe(false);
        expect(isPathInside('/workspace', '/workspace-evil/a.ts')).toBe(false);
    });
});

describe('summarizeChanges', () => {
    const entries = [
        { oldMode: '000000', newMode: '100644', path: 'src/new.ts' },
        { oldMode: '100644', newMode: '100644', path: 'src/old.ts' },
        { oldMode: '100644', newMode: '000000', path: 'gone.txt' },
        { oldMode: '100644', newMode: '100644', path: 'logo.png' },
    ];
    it('joins counts with the status from the raw entries, flags binaries, and keeps the exact total when bounded', () => {
        const numstat = '10\t0\tsrc/new.ts\0' + '3\t2\tsrc/old.ts\0' + '0\t8\tgone.txt\0' + '-\t-\tlogo.png\0';
        expect(summarizeChanges(numstat, entries)).toEqual({
            total: 4,
            files: [
                { path: 'src/new.ts', status: 'added', additions: 10, deletions: 0, binary: false },
                { path: 'src/old.ts', status: 'modified', additions: 3, deletions: 2, binary: false },
                { path: 'gone.txt', status: 'deleted', additions: 0, deletions: 8, binary: false },
                { path: 'logo.png', status: 'modified', additions: 0, deletions: 0, binary: true },
            ],
        });
        expect(summarizeChanges(numstat, entries, 2)).toMatchObject({ total: 4, files: [{ path: 'src/new.ts' }, { path: 'src/old.ts' }] });
        expect(summarizeChanges('', [])).toEqual({ files: [], total: 0 });
    });
});
