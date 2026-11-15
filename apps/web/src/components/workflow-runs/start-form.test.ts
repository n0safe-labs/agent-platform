import { describe, expect, it } from 'vitest';
import { buildInputs, initialValues, startFields, valuesFromInputs } from './start-form';

const document = (inputs: unknown) => ({ id: 'deploy', name: 'Deploy', version: 1, inputs });

describe('startFields', () => {
    it('keeps the declared type, requirement and options', () => {
        const fields = startFields(document([
            { key: 'target', type: 'string', required: true },
            { key: 'retries', type: 'number', label: 'Retries' },
            { key: 'verbose', type: 'boolean', default: true },
            { key: 'channel', type: 'enum', options: ['stable', 'beta'] },
        ]));
        expect(fields.map((field) => [field.key, field.type, field.required])).toEqual([
            ['target', 'string', true],
            ['retries', 'number', false],
            ['verbose', 'boolean', false],
            ['channel', 'enum', false],
        ]);
        expect(fields[1]?.label).toBe('Retries');
        expect(fields[3]?.options).toEqual(['stable', 'beta']);
    });

    it('ignores documents without inputs and declarations the schema rejects', () => {
        expect(startFields(undefined)).toEqual([]);
        expect(startFields({ steps: [] })).toEqual([]);
        expect(startFields(document([{ type: 'string' }, { key: '9bad', type: 'string' }]))).toEqual([]);
    });
});

describe('initialValues', () => {
    it('prints defaults and leaves absent ones empty', () => {
        const fields = startFields(document([
            { key: 'target', type: 'string', default: 'prod' },
            { key: 'paths', type: 'array', default: ['src'] },
            { key: 'dry', type: 'boolean', default: true },
            { key: 'tag', type: 'string' },
        ]));
        expect(initialValues(fields)).toEqual({ target: 'prod', paths: '["src"]', dry: true, tag: '' });
    });

    it('reads raw JSON back into the form', () => {
        const fields = startFields(document([
            { key: 'target', type: 'string' },
            { key: 'retries', type: 'number' },
            { key: 'dry', type: 'boolean' },
            { key: 'env', type: 'object' },
        ]));
        expect(valuesFromInputs(fields, { target: 'prod', retries: 2, dry: 'yes', env: { region: 'eu' } }))
            .toEqual({ target: 'prod', retries: '2', dry: false, env: '{"region":"eu"}' });
    });
});

describe('buildInputs', () => {
    const fields = startFields(document([
        { key: 'target', type: 'string', required: true },
        { key: 'retries', type: 'number' },
        { key: 'dry', type: 'boolean' },
        { key: 'channel', type: 'enum', options: ['stable', 'beta'] },
        { key: 'paths', type: 'array' },
        { key: 'env', type: 'object' },
        { key: 'note', type: 'string' },
    ]));

    it('types the values and drops empty optional fields', () => {
        const result = buildInputs(fields, { target: 'prod', retries: '3', dry: true, channel: 'beta', paths: '["a","b"]', env: '{"region":"eu"}', note: '  ' });
        expect(result.errors).toEqual([]);
        expect(result.inputs).toEqual({ target: 'prod', retries: 3, dry: true, channel: 'beta', paths: ['a', 'b'], env: { region: 'eu' } });
    });

    it('reports a missing required field and unparseable values', () => {
        const result = buildInputs(fields, { target: ' ', retries: 'three', channel: 'nightly', paths: '{}', env: '[]' });
        expect(result.errors).toEqual([
            'target is required.',
            'retries must be a number.',
            'channel must be one of: stable, beta.',
            'paths must be a JSON array.',
            'env must be a JSON object.',
        ]);
        expect(result.inputs).toEqual({ dry: false });
    });
});
