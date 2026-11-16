import { describe, expect, it } from 'vitest';
import { addDiffAnnotation, annotationsForFile, commentedLines, deleteDiffAnnotation, normalizeLineRange, readDiffAnnotations, resolveDiffAnnotation, type AnnotationStorage } from './job-annotations';

const store = (): AnnotationStorage & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

describe('diff annotation line ranges', () => {
    it('normalizes a reversed selection and clamps it to the patch', () => {
        expect(normalizeLineRange(9, 3)).toEqual({ startLine: 3, endLine: 9 });
        expect(normalizeLineRange(0, 4, 20)).toEqual({ startLine: 1, endLine: 4 });
        expect(normalizeLineRange(18, 40, 20)).toEqual({ startLine: 18, endLine: 20 });
        expect(normalizeLineRange(-4, -1, 20)).toBeNull();
        expect(normalizeLineRange(Number.NaN, 2)).toBeNull();
    });

    it('stores a comment per job and file, and resolves it without losing it', () => {
        const storage = store();
        const added = addDiffAnnotation('job-1', { file: 'src/a.ts', startLine: 7, endLine: 4, text: '  why?  ' }, { storage, id: 'a1', createdAt: '2026-01-01T00:00:00.000Z' });
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ id: 'a1', file: 'src/a.ts', startLine: 4, endLine: 7, text: 'why?', resolved: false });
        expect(readDiffAnnotations('job-1', storage)).toHaveLength(1);
        expect(readDiffAnnotations('job-2', storage)).toEqual([]);

        const resolved = resolveDiffAnnotation('job-1', 'a1', true, storage);
        expect(resolved[0]?.resolved).toBe(true);
        expect(readDiffAnnotations('job-1', storage)[0]?.resolved).toBe(true);

        addDiffAnnotation('job-1', { file: 'src/b.ts', startLine: 2, endLine: 2, text: 'second' }, { storage, id: 'b1' });
        expect(annotationsForFile(readDiffAnnotations('job-1', storage), 'src/a.ts').map((entry) => entry.id)).toEqual(['a1']);
        expect(deleteDiffAnnotation('job-1', 'a1', storage).map((entry) => entry.id)).toEqual(['b1']);
    });

    it('rejects blank text and keeps only valid rows from a corrupt store', () => {
        const storage = store();
        expect(addDiffAnnotation('job', { file: 'a', startLine: 1, endLine: 2, text: '   ' }, { storage })).toEqual([]);
        storage.setItem('job-diff-annotations:job', JSON.stringify([{ id: 'x', file: '', startLine: 1, endLine: 1, text: 't', createdAt: '2026-01-01T00:00:00.000Z' }]));
        expect(readDiffAnnotations('job', storage)).toEqual([]);
    });

    it('tints only the lines of unresolved comments', () => {
        const base = { file: 'a', text: 't', createdAt: '2026-01-01T00:00:00.000Z' };
        expect([...commentedLines([
            { ...base, id: '1', startLine: 2, endLine: 4, resolved: false },
            { ...base, id: '2', startLine: 9, endLine: 9, resolved: true },
        ])]).toEqual([2, 3, 4]);
    });
});
