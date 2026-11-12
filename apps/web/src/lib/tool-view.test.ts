import { describe, expect, it } from 'vitest';
import { describeTool, groupSummary, shortPath, toolKind } from './tool-view';

const call = (name: string, input: unknown, output?: string, extra: Record<string, unknown> = {}) => ({ name, input: JSON.stringify(input), output, ...extra }) as never;

describe('toolKind', () => {
    it('recognises the same job under every vocabulary', () => {
        for (const name of ['Bash', 'bash', 'run_command', 'run_in_terminal']) expect(toolKind(name)).toBe('shell');
        for (const name of ['Edit', 'edit', 'replace_in_file', 'replace_string_in_file']) expect(toolKind(name)).toBe('edit');
        for (const name of ['Read', 'read', 'read_file']) expect(toolKind(name)).toBe('read');
        for (const name of ['Grep', 'grep', 'search', 'grep_search']) expect(toolKind(name)).toBe('search');
        for (const name of ['Glob', 'glob', 'find_files', 'file_search']) expect(toolKind(name)).toBe('find');
        for (const name of ['TodoWrite', 'todowrite', 'todo_write', 'manage_todo_list']) expect(toolKind(name)).toBe('plan');
        expect(toolKind('mcp__github__list_issues')).toBe('mcp');
        expect(toolKind('git_diff')).toBe('git');
        expect(toolKind('whatever')).toBe('other');
    });
});

describe('describeTool', () => {
    it('shows an edit as a diff with its size', () => {
        const view = describeTool(call('Edit', { file_path: 'src/a.ts', old_string: 'a = 1\nb = 2', new_string: 'a = 3' }));
        expect(view).toMatchObject({ kind: 'edit', verb: 'Edited', target: 'src/a.ts', diff: { removed: ['a = 1', 'b = 2'], added: ['a = 3'] } });
        expect(view.chips).toEqual([{ text: '+1 −2', tone: 'warn' }]);
    });

    it('reads the exit code of a command and flags failure', () => {
        const ok = describeTool(call('run_command', { command: 'bun test' }, 'exit code 0\nall good'));
        expect(ok).toMatchObject({ kind: 'shell', command: 'bun test', exitCode: 0 });
        expect(ok.chips[0]).toEqual({ text: 'exit 0', tone: 'ok' });
        const bad = describeTool(call('Bash', { command: 'false' }, '[timed out after 5s]\nexit code 1\n'));
        expect(bad.chips.map((chip) => chip.text)).toEqual(['exit 1', 'timed out']);
    });

    it('counts results of a search and says when there are none', () => {
        expect(describeTool(call('grep', { pattern: 'TODO', path: 'src' }, 'a.ts:1: TODO\nb.ts:9: TODO')).chips.map((chip) => chip.text)).toEqual(['in src', '2 matches']);
        expect(describeTool(call('search', { pattern: 'x' }, 'No matches')).chips.map((chip) => chip.text)).toEqual(['no results']);
        expect(describeTool(call('find_files', { pattern: '*.ts' }, 'a.ts')).chips.map((chip) => chip.text)).toEqual(['1 file']);
    });

    it('reads a plan whichever way it was spelled', () => {
        const view = describeTool(call('manage_todo_list', { todoList: [{ content: 'A', status: 'completed' }, { title: 'B', status: 'in-progress' }, { text: 'C' }] }));
        expect(view.todos).toEqual([{ text: 'A', status: 'completed' }, { text: 'B', status: 'in_progress' }, { text: 'C', status: 'pending' }]);
        expect(view.target).toBe('1 of 3 done');
    });

    it('splits an MCP call into server and tool, and survives bad input', () => {
        expect(describeTool(call('mcp__github__list_issues', { query: 'bug' }))).toMatchObject({ kind: 'mcp', server: 'github', verb: 'list_issues', target: 'bug' });
        expect(describeTool({ name: 'Read', input: '{not json', output: undefined } as never)).toMatchObject({ kind: 'read', target: '' });
    });
});

describe('groupSummary and shortPath', () => {
    it('counts by kind in order of first appearance', () => {
        expect(groupSummary([{ name: 'Read' }, { name: 'read_file' }, { name: 'Edit' }, { name: 'Bash' }, { name: 'Bash' }])).toBe('2 reads · 1 edit · 2 commands');
    });

    it('cuts a long path from the left so the file name stays', () => {
        expect(shortPath('a/b.ts')).toBe('a/b.ts');
        const long = `${'dir/'.repeat(30)}file.ts`;
        expect(shortPath(long, 20).endsWith('file.ts')).toBe(true);
        expect(shortPath(long, 20).length).toBe(20);
    });
});
