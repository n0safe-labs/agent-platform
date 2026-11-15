import { describe, expect, it } from 'vitest';
import { renderHeaderLines, secretHeaderNames, validateHeaderLines } from './mcp-headers';

describe('MCP header validation', () => {
    it('keeps the valid lines and explains every dropped one', () => {
        const result = validateHeaderLines('Authorization: Bearer abc\nX-Tenant=acme\n\nNo-colon\nBad Header: x\nEmpty:');
        expect(result.headers).toEqual({ Authorization: 'Bearer abc', 'X-Tenant': 'acme' });
        expect(result.errors).toEqual([
            '“No-colon” has no “:”; use Name: value.',
            '“Bad Header” is not a valid header name.',
            '“Empty” has no value.',
        ]);
    });

    it('warns when a name is repeated, keeping the last value', () => {
        const result = validateHeaderLines('X-A: 1\nX-A: 2');
        expect(result.headers).toEqual({ 'X-A': '2' });
        expect(result.errors).toEqual(['“X-A” appears more than once; the last value wins.']);
    });

    it('renders headers back into the editor', () => {
        expect(renderHeaderLines({ Authorization: 'Bearer abc', 'X-Tenant': 'acme' })).toBe('Authorization: Bearer abc\nX-Tenant: acme');
        expect(renderHeaderLines(undefined)).toBe('');
    });

    it('finds header names that look like credentials', () => {
        expect(secretHeaderNames({ Authorization: 'Bearer x', 'X-Tenant': 'acme', 'X-Api-Key': 'k', 'X-Trace': '1' })).toEqual(['Authorization', 'X-Api-Key']);
        expect(secretHeaderNames(undefined)).toEqual([]);
    });
});
