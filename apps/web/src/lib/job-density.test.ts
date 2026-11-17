import { describe, expect, it } from 'vitest';
import { densityRowClass, parseJobDensity, readJobDensity, writeJobDensity } from './job-density';

const storage = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
    };
};

describe('job density', () => {
    it('only accepts the two known values', () => {
        expect(parseJobDensity('compact')).toBe('compact');
        expect(parseJobDensity('comfortable')).toBe('comfortable');
        expect(parseJobDensity(undefined)).toBe('comfortable');
        expect(parseJobDensity('dense')).toBe('comfortable');
    });

    it('persists the choice and survives broken storage', () => {
        const localStorage = storage({ 'ap-job-density': 'compact' });
        (globalThis as { window?: unknown }).window = { localStorage };
        expect(readJobDensity()).toBe('compact');
        writeJobDensity('comfortable');
        expect(localStorage.getItem('ap-job-density')).toBe('comfortable');
        localStorage.getItem = () => {
            throw new Error('blocked');
        };
        expect(readJobDensity()).toBe('comfortable');
        delete (globalThis as { window?: unknown }).window;
    });

    it('keeps every column and only tightens the row', () => {
        expect(densityRowClass('compact')).toContain('py-1');
        expect(densityRowClass('comfortable')).toContain('py-2.5');
        expect(densityRowClass('compact')).not.toContain('hidden');
    });
});
