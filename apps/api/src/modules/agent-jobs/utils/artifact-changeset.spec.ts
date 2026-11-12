import { describe, expect, it } from 'vitest';
import { parseRawDiff, validateChangeSet, type ChangeEntry } from './artifact';

const entry = (over: Partial<ChangeEntry> & { path: string }): ChangeEntry => ({
    status: 'M',
    oldMode: '100644',
    newMode: '100644',
    ...over,
});
const limits = { maxFileBytes: 1000 };

describe('validateChangeSet', () => {
    it('accepts ordinary file changes', () => {
        const result = validateChangeSet([entry({ path: 'src/a.ts' }), entry({ path: 'run.sh', newMode: '100755' })], limits);
        expect(result.ok).toBe(true);
    });

    it('rejects symlinks and submodules', () => {
        const result = validateChangeSet(
            [
                entry({ path: 'link', status: 'A', oldMode: '000000', newMode: '120000' }),
                entry({ path: 'sub', status: 'A', oldMode: '000000', newMode: '160000' }),
            ],
            limits,
        );
        expect(result.ok).toBe(false);
        expect(result.rejected).toHaveLength(2);
    });

    it.each(['.git/config', 'a/.git/hooks/pre-commit', '.GIT/x', '.gitmodules', '../escape', '/abs', 'a//b', 'a/./b'])(
        'rejects dangerous path %s',
        (path) => {
            expect(validateChangeSet([entry({ path })], limits).ok).toBe(false);
        },
    );

    it('rejects protected paths (CI workflows, workspace scaffolding)', () => {
        expect(validateChangeSet([entry({ path: '.github/workflows/ci.yml' })], limits).ok).toBe(false);
        expect(validateChangeSet([entry({ path: '.scope/other/file' })], limits).ok).toBe(false);
        expect(validateChangeSet([entry({ path: '.github/CODEOWNERS' })], limits).ok).toBe(true);
    });

    it('rejects oversized files and too many files', () => {
        expect(validateChangeSet([entry({ path: 'big.bin', size: 5000 })], limits).ok).toBe(false);
        const many = Array.from({ length: 5 }, (_, i) => entry({ path: `f${i}` }));
        expect(validateChangeSet(many, { ...limits, maxFiles: 3 }).ok).toBe(false);
    });
});

describe('parseRawDiff', () => {
    const sha = 'a'.repeat(40);
    const zero = '0'.repeat(40);
    it('parses NUL separated raw diff', () => {
        const raw = `:100644 100644 ${sha} ${sha} M\0a.txt\0:000000 100644 ${zero} ${sha} A\0dir/b.txt\0`;
        expect(parseRawDiff(raw)).toEqual([
            { status: 'M', oldMode: '100644', newMode: '100644', path: 'a.txt' },
            { status: 'A', oldMode: '000000', newMode: '100644', path: 'dir/b.txt' },
        ]);
    });
    it('fails closed on unparseable lines', () => {
        const [bad] = parseRawDiff('garbage\0weird\0');
        expect(validateChangeSet([bad], limits).ok).toBe(false);
    });
    it('handles empty output', () => {
        expect(parseRawDiff('')).toEqual([]);
    });
});
