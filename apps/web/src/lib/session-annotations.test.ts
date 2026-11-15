import { describe, expect, it } from 'vitest';
import { addAnnotation, annotationKey, deleteAnnotation, editAnnotation, readAnnotations, writeAnnotations, type AnnotationStorage } from './session-annotations';

const memoryStorage = (): AnnotationStorage & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return { map, getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value) };
};

describe('session annotations', () => {
    it('starts empty and survives a round trip', () => {
        const storage = memoryStorage();
        expect(readAnnotations('job', storage)).toEqual([]);
        const target = { domId: 'tool-c1', label: 'Ran bun test' };
        const list = addAnnotation('job', { text: '  Check this failure  ', target }, { storage, id: 'a1', createdAt: '2026-01-01T00:00:00.000Z' });
        expect(list).toEqual([{ id: 'a1', text: 'Check this failure', createdAt: '2026-01-01T00:00:00.000Z', target }]);
        expect(readAnnotations('job', storage)).toEqual(list);
        expect(storage.map.get(annotationKey('job'))).toContain('Check this failure');
    });

    it('keeps jobs apart and edits and deletes in place', () => {
        const storage = memoryStorage();
        addAnnotation('one', { text: 'First' }, { storage, id: 'a1', createdAt: '2026-01-01T00:00:00.000Z' });
        addAnnotation('two', { text: 'Other job' }, { storage, id: 'b1', createdAt: '2026-01-01T00:00:01.000Z' });
        const edited = editAnnotation('one', 'a1', 'Changed', storage);
        expect(edited).toEqual([expect.objectContaining({ id: 'a1', text: 'Changed' })]);
        expect(readAnnotations('two', storage)).toEqual([expect.objectContaining({ id: 'b1', text: 'Other job' })]);
        expect(deleteAnnotation('one', 'a1', storage)).toEqual([]);
        expect(readAnnotations('one', storage)).toEqual([]);
    });

    it('ignores blank edits and corrupt or foreign data', () => {
        const storage = memoryStorage();
        addAnnotation('job', { text: 'Keep me' }, { storage, id: 'a1', createdAt: '2026-01-01T00:00:00.000Z' });
        expect(editAnnotation('job', 'a1', '   ', storage)).toEqual([expect.objectContaining({ text: 'Keep me' })]);
        storage.setItem(annotationKey('job'), '{not json');
        expect(readAnnotations('job', storage)).toEqual([]);
        storage.setItem(annotationKey('job'), JSON.stringify([{ id: 'x', text: '', createdAt: 'nope' }, { id: 'a2', text: 'Fine', createdAt: '2026-01-01T00:00:00.000Z' }]));
        expect(readAnnotations('job', storage)).toEqual([expect.objectContaining({ id: 'a2', text: 'Fine' })]);
    });

    it('does not remember a blank note and tolerates storage that throws', () => {
        const storage = memoryStorage();
        expect(addAnnotation('job', { text: '   ' }, { storage, id: 'a1' })).toEqual([]);
        const broken: AnnotationStorage = {
            getItem: () => {
                throw new Error('private mode');
            },
            setItem: () => {
                throw new Error('quota');
            },
        };
        expect(readAnnotations('job', broken)).toEqual([]);
        expect(() => writeAnnotations('job', [], broken)).not.toThrow();
    });
});
