import { describe, expect, test } from 'bun:test';
import { buildUrl, encodeQuery } from './url';

describe('encodeQuery', () => {
    test('serializes primitives and skips nullish values', () => {
        expect(encodeQuery({ a: 1, b: true, c: 'x', d: undefined, e: null })).toEqual([
            ['a', '1'],
            ['b', 'true'],
            ['c', 'x'],
        ]);
    });

    test('uses bracket notation for arrays and nested objects like the OpenAPI link', () => {
        expect(encodeQuery({ tags: ['a', 'b'], filter: { state: 'RUNNING', limit: 2 } })).toEqual([
            ['tags[0]', 'a'],
            ['tags[1]', 'b'],
            ['filter[state]', 'RUNNING'],
            ['filter[limit]', '2'],
        ]);
    });
});

describe('buildUrl', () => {
    test('joins base and route paths without duplicate slashes', () => {
        expect(buildUrl('http://localhost:9005/', '/agent-jobs/list')).toBe('http://localhost:9005/agent-jobs/list');
        expect(buildUrl('http://localhost:9005', 'agent-jobs/list')).toBe('http://localhost:9005/agent-jobs/list');
    });

    test('keeps a base path prefix and appends the query', () => {
        const url = new URL(buildUrl('https://example.test/api/', '/jobs/get', { jobId: 'abc', version: 2 }));
        expect(url.pathname).toBe('/api/jobs/get');
        expect(url.searchParams.get('jobId')).toBe('abc');
        expect(url.searchParams.get('version')).toBe('2');
    });

    test('drops a query or hash already present on the base', () => {
        expect(buildUrl('http://localhost:9005?debug=1#x', '/health')).toBe('http://localhost:9005/health');
    });
});
