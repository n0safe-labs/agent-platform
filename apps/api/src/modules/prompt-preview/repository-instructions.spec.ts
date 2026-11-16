import { describe, expect, it } from 'vitest';
import { MAX_REPOSITORY_INSTRUCTIONS_CHARS, parseInstructionStream, renderRepositoryInstructions, readRepositoryInstructions } from './repository-instructions';

describe('renderRepositoryInstructions', () => {
    it('renders found files in precedence order, bounded, and says what was left out', () => {
        const result = renderRepositoryInstructions(
            [
                { path: 'CONTRIBUTING.md', text: 'Run bun test.' },
                { path: 'AGENTS.md', text: 'Use tabs.' },
            ],
            { maxChars: 200 },
        );
        expect(result.files).toEqual(['AGENTS.md', 'CONTRIBUTING.md']);
        expect(result.text.indexOf('AGENTS.md')).toBeLessThan(result.text.indexOf('CONTRIBUTING.md'));
        expect(result.text).toContain('Use tabs.');
    });

    it('drops identical copies and short pointer stubs', () => {
        const stub = renderRepositoryInstructions([
            { path: 'AGENTS.md', text: 'See CLAUDE.md.' },
            { path: 'CLAUDE.md', text: 'Real rules here.' },
        ]);
        expect(stub.files).toEqual(['CLAUDE.md']);

        const copy = renderRepositoryInstructions([
            { path: 'AGENTS.md', text: 'Same text.' },
            { path: 'CONTRIBUTING.md', text: 'Same   text.' },
        ]);
        expect(copy.files).toEqual(['AGENTS.md']);
    });

    it('keeps the block bounded and reports the files it could not fit', () => {
        const long = 'x'.repeat(MAX_REPOSITORY_INSTRUCTIONS_CHARS);
        const result = renderRepositoryInstructions([
            { path: 'AGENTS.md', text: long },
            { path: 'CONTRIBUTING.md', text: 'More rules.' },
        ]);
        expect(result.text.length).toBeLessThan(MAX_REPOSITORY_INSTRUCTIONS_CHARS + 300);
        expect(result.omitted).toContain('CONTRIBUTING.md');
        expect(result.text).toContain('left out');
    });

    it('gives a runtime that reads the files itself a pointer instead of a second copy', () => {
        const result = renderRepositoryInstructions([{ path: 'AGENTS.md', text: 'Very long rules. '.repeat(100) }], { nativeReads: true });
        expect(result.text).toContain('Read them from the workspace');
        expect(result.text).toContain('AGENTS.md');
        expect(result.text).not.toContain('Very long rules.');
    });

    it('says nothing when the repository has no instruction files', () => {
        expect(renderRepositoryInstructions([]).text).toBe('');
        expect(renderRepositoryInstructions([{ path: 'AGENTS.md', text: '   ' }])).toEqual({ text: '', files: [], omitted: [] });
    });
});

describe('parseInstructionStream', () => {
    it('reads the marker/cat stream back into files', () => {
        const stream = '\n@@AGENT_INSTRUCTION_FILE:AGENTS.md\nline one\nline two\n\n@@AGENT_INSTRUCTION_FILE:CONTRIBUTING.md\nbe nice\n';
        expect(parseInstructionStream(stream)).toEqual([
            { path: 'AGENTS.md', text: 'line one\nline two\n' },
            { path: 'CONTRIBUTING.md', text: 'be nice\n' },
        ]);
    });
});

describe('readRepositoryInstructions', () => {
    const runtime = (result: { exitCode: number; stdout: Buffer } | Error) => ({
        exec: async () => {
            if (result instanceof Error) throw result;
            return { ...result, stderr: '' };
        },
    });

    it('reads from the worker checkout with one bounded command', async () => {
        const calls: unknown[] = [];
        const fake = {
            exec: async (_id: string, command: string[], options: unknown) => {
                calls.push({ command, options });
                return { exitCode: 0, stdout: Buffer.from('@@AGENT_INSTRUCTION_FILE:AGENTS.md\nUse tabs.\n'), stderr: '' };
            },
        };
        const result = await readRepositoryInstructions(fake as never, 'worker-1');
        expect(result.files).toEqual(['AGENTS.md']);
        expect(calls).toHaveLength(1);
        expect((calls[0] as { command: string[] }).command[0]).toBe('sh');
    });

    it('never fails a run when the worker cannot read the files', async () => {
        expect((await readRepositoryInstructions(runtime(new Error('gone')) as never, 'w')).text).toBe('');
        expect((await readRepositoryInstructions(runtime({ exitCode: 1, stdout: Buffer.from('') }) as never, 'w')).text).toBe('');
    });
});
