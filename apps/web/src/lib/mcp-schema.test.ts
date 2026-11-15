import { describe, expect, it } from 'vitest';
import { inputCount, looksSecret, missingRequired, parseInputSchema, readHeader, schemaDocumentData, schemaProblems, writeHeader } from './mcp-schema';

describe('MCP input schema', () => {
    it('reads stored data without trusting it, dropping junk and case-insensitive duplicates', () => {
        const schema = parseInputSchema({
            inputs: [
                { key: 'Authorization', label: 'API key', required: true, secret: true, placeholder: 'Bearer …' },
                { key: 'authorization', label: 'duplicate' },
                { key: 'X-Tenant' },
                { key: 'Bad Header' },
                { key: '' },
                'nope',
                null,
                { key: 'X-Api-Key', secret: false },
            ],
        });
        expect(schema.inputs).toEqual([
            { key: 'Authorization', label: 'API key', required: true, secret: true, placeholder: 'Bearer …' },
            { key: 'X-Tenant', label: 'X-Tenant', required: true, secret: false, placeholder: '' },
            { key: 'X-Api-Key', label: 'X-Api-Key', required: true, secret: false, placeholder: '' },
        ]);
        expect(parseInputSchema(null)).toEqual({ inputs: [] });
        expect(parseInputSchema({ inputs: 'nope' })).toEqual({ inputs: [] });
    });

    it('round-trips to document data trimmed and typed', () => {
        const schema = parseInputSchema({ inputs: [{ key: ' Authorization ', label: ' ', required: false, secret: true, placeholder: ' sk-… ' }] });
        expect(schemaDocumentData(schema)).toEqual({
            inputs: [{ key: 'Authorization', label: 'Authorization', required: false, secret: true, placeholder: 'sk-…' }],
        });
    });

    it('explains what blocks a save', () => {
        const problems = schemaProblems({
            inputs: [
                { key: '', label: '', required: true, secret: false, placeholder: '' },
                { key: 'Bad Header', label: '', required: true, secret: false, placeholder: '' },
                { key: 'X-A', label: '', required: true, secret: false, placeholder: '' },
                { key: 'x-a', label: '', required: true, secret: false, placeholder: '' },
            ],
        });
        expect(problems.map((problem) => problem.message)).toEqual([
            'Name the header, for example Authorization.',
            '“Bad Header” is not a valid header name.',
            '“x-a” is already listed.',
        ]);
        expect(schemaProblems({ inputs: [{ key: 'Authorization', label: '', required: true, secret: false, placeholder: '' }] })).toEqual([]);
    });

    it('finds missing required values case-insensitively', () => {
        const schema = parseInputSchema({ inputs: [{ key: 'Authorization', required: true }, { key: 'X-Tenant', required: false }, { key: 'X-Api-Key', required: true }] });
        expect(missingRequired(schema, { authorization: 'Bearer x', 'X-Api-Key': '  ' }).map((input) => input.key)).toEqual(['X-Api-Key']);
        expect(missingRequired(schema, undefined).map((input) => input.key)).toEqual(['Authorization', 'X-Api-Key']);
        expect(inputCount(schema)).toBe(3);
        expect(inputCount(undefined)).toBe(0);
    });

    it('reads and writes a header without keeping two spellings', () => {
        const headers = writeHeader({ authorization: 'old', 'X-Tenant': 'acme' }, 'Authorization', 'Bearer new');
        expect(headers).toEqual({ 'X-Tenant': 'acme', Authorization: 'Bearer new' });
        expect(readHeader(headers, 'AUTHORIZATION')).toBe('Bearer new');
        expect(readHeader(headers, 'missing')).toBe('');
        expect(writeHeader(headers, 'Authorization', '')).toEqual({ 'X-Tenant': 'acme' });
        expect(writeHeader({}, 'X-Note', 'one\ntwo')).toEqual({ 'X-Note': 'one two' });
    });

    it('flags credential-ish header names', () => {
        expect(looksSecret('Authorization')).toBe(true);
        expect(looksSecret('X-Api-Key')).toBe(true);
        expect(looksSecret('X-Tenant')).toBe(false);
    });
});
