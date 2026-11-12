import { describe, expect, it } from 'vitest';
import { covers, overlapsBetween, pathsOverlap } from './overlap';
import { touchedPaths } from './touched-paths';

describe('overlap', () => {
    it('a folder covers what is inside it, with or without the trailing slash', () => {
        expect(covers('src/payments', 'src/payments/charge.ts')).toBe(true);
        expect(covers('src/payments/', 'src/payments/charge.ts')).toBe(true);
        expect(covers('src/payments/charge.ts', 'src/payments')).toBe(false);
        expect(covers('src/pay', 'src/payments/charge.ts')).toBe(false); // a name prefix is not a folder
        expect(covers('', 'a')).toBe(false);
    });

    it('two paths overlap when either covers the other', () => {
        expect(pathsOverlap('src/payments/', 'src/payments/charge.ts')).toBe(true);
        expect(pathsOverlap('src/payments/charge.ts', 'src/payments')).toBe(true);
        expect(pathsOverlap('src/a.ts', 'src/b.ts')).toBe(false);
        expect(pathsOverlap('./docs/', '/docs/api.md')).toBe(true);
    });

    it('lists the narrower place of each overlapping pair, once', () => {
        expect(overlapsBetween(['src/payments/', 'docs/a.md'], ['src/payments/charge.ts', 'src/payments/refund.ts', 'README.md'])).toEqual(['src/payments/charge.ts', 'src/payments/refund.ts']);
        expect(overlapsBetween(['a.ts'], ['b.ts'])).toEqual([]);
        expect(overlapsBetween([], ['b.ts'])).toEqual([]);
    });
});

describe('touchedPaths', () => {
    const tool = (toolName: string, input: unknown) => ({ type: 'agent.tool.started', payload: { toolName, input: typeof input === 'string' ? input : JSON.stringify(input) } });

    it('reads the files that were written, whatever the tool vocabulary', () => {
        const found = touchedPaths([
            tool('write_file', { path: 'src/a.ts', content: 'x' }),
            tool('Edit', { file_path: '/workspace/src/b.ts', old_string: 'a', new_string: 'b' }),
            tool('edit', { filePath: './src/c.ts' }),
            tool('move_file', { from: 'old.ts', to: 'new.ts' }),
            tool('read_file', { path: 'src/not-written.ts' }),
            tool('run_command', { command: 'ls' }),
        ]);
        expect(found.map((entry) => entry.path).sort()).toEqual(['new.ts', 'old.ts', 'src/a.ts', 'src/b.ts', 'src/c.ts']);
        expect(found.every((entry) => entry.repository === null)).toBe(true);
    });

    it('knows another repository the job writes to, and ignores places that are never changes', () => {
        const found = touchedPaths([
            tool('write_file', { path: '.repos/acme__admin-api/src/x.ts' }),
            tool('write_file', { path: '.scope/other/readme.md' }),
            tool('write_file', { path: '../escape.ts' }),
            tool('write_file', { path: '.git/config' }),
        ]);
        expect(found).toEqual([{ repository: 'acme/admin-api', path: 'src/x.ts' }]);
    });

    it('survives odd events and removes duplicates', () => {
        const found = touchedPaths([{ type: 'agent.tool.started', payload: null }, tool('write_file', 'not json'), tool('write_file', { path: 'a.ts' }), tool('write_file', { path: 'a.ts' }), { type: 'agent.tool.completed', payload: { toolName: 'write_file' } }]);
        expect(found).toEqual([{ repository: null, path: 'a.ts' }]);
    });
});
