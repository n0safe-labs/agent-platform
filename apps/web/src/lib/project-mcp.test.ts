import { describe, expect, it } from 'vitest';
import { parseHeaderLines, renderHeaderLines } from './project-mcp';

describe('project MCP headers', () => {
    it('reads one header per line, accepting : or = and dropping what HTTP cannot carry', () => {
        expect(parseHeaderLines('Authorization: Bearer abc\nX-Tenant=acme\n\nNo-colon\nBad Header: x\nEmpty:')).toEqual({
            Authorization: 'Bearer abc',
            'X-Tenant': 'acme',
        });
    });

    it('renders the saved headers back into the editor', () => {
        expect(renderHeaderLines({ Authorization: 'Bearer abc', 'X-Tenant': 'acme' })).toBe('Authorization: Bearer abc\nX-Tenant: acme');
        expect(renderHeaderLines(undefined)).toBe('');
    });
});
