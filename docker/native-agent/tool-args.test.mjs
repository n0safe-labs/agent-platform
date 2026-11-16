import assert from 'node:assert/strict';
import test from 'node:test';
import { describeRepairs, repairToolArguments, schemaFor } from './tool-args.mjs';

const definitions = [
    { type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' } }, required: ['path'] } } },
    { type: 'function', function: { name: 'find_files', parameters: { type: 'object', properties: { pattern: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } }, deep: { type: 'boolean' } }, required: ['pattern'] } } },
    { type: 'function', function: { name: 'git_status', parameters: { type: 'object', properties: {} } } },
];

test('a double-encoded JSON string is parsed once more', () => {
    const repaired = repairToolArguments(definitions, 'read_file', JSON.stringify(JSON.stringify({ path: 'src/a.ts' })));
    assert.deepEqual(repaired.args, { path: 'src/a.ts' });
    assert.ok(repaired.repairs.some((repair) => repair.kind === 'double-encoded'));
});

test('a bare string fills the one required string field', () => {
    const repaired = repairToolArguments(definitions, 'read_file', 'src/a.ts');
    assert.deepEqual(repaired.args, { path: 'src/a.ts' });
    assert.equal(repaired.repairs[0].kind, 'bare-value');
});

test('wrong scalar types are coerced and reported', () => {
    const repaired = repairToolArguments(definitions, 'read_file', { path: 'src/a.ts', start_line: '12' });
    assert.equal(repaired.args.start_line, 12);
    assert.deepEqual(repaired.repairs.map((repair) => repair.kind), ['type']);
});

test('extra quotes around a string are stripped, unknown fields are left alone', () => {
    const repaired = repairToolArguments(definitions, 'read_file', { path: '"src/a.ts"', confirm: true });
    assert.equal(repaired.args.path, 'src/a.ts');
    assert.equal(repaired.args.confirm, true, 'loop-level arguments survive the schema pass');
    assert.equal(repaired.repairs[0].kind, 'extra-quotes');
});

test('a JSON string for an array, a scalar for a list and string booleans are repaired', () => {
    const repaired = repairToolArguments(definitions, 'find_files', { pattern: '*.ts', paths: '["src"]', deep: 'true' });
    assert.deepEqual(repaired.args.paths, ['src']);
    assert.equal(repaired.args.deep, true);
    const scalar = repairToolArguments(definitions, 'find_files', { pattern: '*.ts', paths: 'src' });
    assert.deepEqual(scalar.args.paths, ['src']);
});

test('fenced JSON and a trailing comma are accepted', () => {
    const fenced = repairToolArguments(definitions, 'read_file', '```json\n{"path": "src/a.ts",}\n```');
    assert.deepEqual(fenced.args, { path: 'src/a.ts' });
});

test('an unrepairable payload and a missing required field are clear errors', () => {
    assert.match(repairToolArguments(definitions, 'read_file', 'not json at all').args?.path ?? '', /not json at all/);
    assert.match(repairToolArguments([{ function: { name: 'two', parameters: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a', 'b'] } } }], 'two', 'nonsense').error, /not valid JSON/);
    assert.match(repairToolArguments(definitions, 'read_file', { start_line: 3 }).error, /missing required `path`/);
});

test('valid arguments are left untouched and unknown tools pass through', () => {
    assert.deepEqual(repairToolArguments(definitions, 'read_file', { path: 'a.ts' }), { args: { path: 'a.ts' }, repairs: [] });
    assert.deepEqual(repairToolArguments(definitions, 'plan_write', { goal: 'x' }), { args: { goal: 'x' }, repairs: [] });
    assert.equal(schemaFor(definitions, 'find_files').name, 'find_files');
    assert.equal(describeRepairs([]), '');
    assert.match(describeRepairs([{ field: 'start_line', kind: 'type', from: '"3"', to: '3' }]), /start_line: type/);
});
