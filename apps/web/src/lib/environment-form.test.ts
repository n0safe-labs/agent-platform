import { describe, expect, it } from 'vitest';
import { addApplies, cleanEndpoints, compareEnvironments, defaultProtected, effectiveAllowWrites, effectiveProtected, endpointProblem, factsToRows, kindSuggestions, rowsToFacts } from './environment-form';

describe('protection', () => {
    it('production is protected by default, and an explicit choice wins', () => {
        expect(defaultProtected('Production')).toBe(true);
        expect(defaultProtected('qa-eu')).toBe(false);
        expect(effectiveProtected('production', null)).toBe(true);
        expect(effectiveProtected('production', false)).toBe(false);
        expect(effectiveProtected('qa-eu', true)).toBe(true);
    });
    it('writes never apply to a protected environment', () => {
        expect(effectiveAllowWrites(true, true)).toBe(false);
        expect(effectiveAllowWrites(true, false)).toBe(true);
    });
});

describe('endpoints', () => {
    it('drops empty rows and defaults the type', () => {
        expect(cleanEndpoints([{ name: ' admin ', url: ' https://a.io ', type: '', notes: ' x ' }, { name: '', url: '', type: 'web', notes: '' }])).toEqual([{ name: 'admin', url: 'https://a.io', type: 'web', notes: 'x' }]);
    });
    it('flags a half filled row', () => {
        expect(endpointProblem([{ name: 'a', url: '', type: 'web', notes: '' }])).not.toBeNull();
        expect(endpointProblem([{ name: '', url: '', type: 'web', notes: '' }])).toBeNull();
    });
});

describe('facts', () => {
    it('round-trips and ignores rows without a key', () => {
        expect(factsToRows({ region: 'eu' })).toEqual([{ key: 'region', value: 'eu' }]);
        expect(rowsToFacts([{ key: ' region ', value: ' eu ' }, { key: '', value: 'x' }, { key: 'region', value: 'us' }])).toEqual({ region: 'us' });
    });
});

describe('lists', () => {
    it('adds to appliesTo without duplicates', () => {
        expect(addApplies(['a'], ' b ')).toEqual(['a', 'b']);
        expect(addApplies(['a'], 'a')).toEqual(['a']);
        expect(addApplies(['a'], '  ')).toEqual(['a']);
    });
    it('suggests the standard kinds first, then those in use', () => {
        expect(kindSuggestions(['qa-eu', 'staging', ' '])).toEqual(['production', 'staging', 'preview', 'local', 'other', 'qa-eu']);
    });
    it('orders environments by kind then name', () => {
        const list = [{ kind: 'qa', name: 'b' }, { kind: 'staging', name: 'z' }, { kind: 'production', name: 'p' }, { kind: 'staging', name: 'a' }];
        expect([...list].sort(compareEnvironments).map((e) => e.name)).toEqual(['p', 'a', 'z', 'b']);
    });
});
