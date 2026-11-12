import type { ToolPart } from './session';

/**
 * What a tool call IS, whatever the agent calls it: the platform's own tools, the Claude Code, OpenCode and VS Code
 * vocabularies and MCP tools all become one of a few kinds, so the session can show "Edited src/a.ts +3 −1" instead
 * of a raw name and a JSON blob. Pure functions: nothing here touches the page.
 */
export type ToolKind = 'shell' | 'read' | 'edit' | 'write' | 'search' | 'find' | 'list' | 'plan' | 'git' | 'delete' | 'move' | 'ask' | 'show' | 'mcp' | 'other';

export const toolKind = (name: string): ToolKind => {
    const n = name.trim();
    if (/^mcp__/.test(n)) return 'mcp';
    if (/^(request_information)$/.test(n)) return 'ask';
    if (/^(request_access|request_context|present)$/i.test(n)) return 'show';
    if (/^(bash|run_command|run_in_terminal|shell|exec|execute)$/i.test(n)) return 'shell';
    if (/^(todowrite|todo_write|todoread|manage_todo_list)$/i.test(n)) return 'plan';
    if (/^(edit|replace_in_file|replace_string_in_file|multiedit|patch|apply_patch|str_replace\w*)$/i.test(n)) return 'edit';
    if (/^(write|write_file|create_file)$/i.test(n)) return 'write';
    if (/^(read|read_file|view|cat)$/i.test(n)) return 'read';
    if (/^(grep|search|grep_search|rg|semantic_search)$/i.test(n)) return 'search';
    if (/^(glob|find_files|file_search)$/i.test(n)) return 'find';
    if (/^(ls|list|list_files|list_dir)$/i.test(n)) return 'list';
    if (/^git_/i.test(n)) return 'git';
    if (/^delete_file$/i.test(n)) return 'delete';
    if (/^move_file$/i.test(n)) return 'move';
    return 'other';
};

const LABEL: Record<ToolKind, { one: string; many: string; verb: string }> = {
    shell: { one: 'command', many: 'commands', verb: 'Ran' },
    read: { one: 'read', many: 'reads', verb: 'Read' },
    edit: { one: 'edit', many: 'edits', verb: 'Edited' },
    write: { one: 'new file', many: 'new files', verb: 'Wrote' },
    search: { one: 'search', many: 'searches', verb: 'Searched' },
    find: { one: 'file search', many: 'file searches', verb: 'Found files' },
    list: { one: 'listing', many: 'listings', verb: 'Listed' },
    plan: { one: 'plan update', many: 'plan updates', verb: 'Updated the plan' },
    git: { one: 'git check', many: 'git checks', verb: 'Checked' },
    delete: { one: 'deletion', many: 'deletions', verb: 'Deleted' },
    move: { one: 'move', many: 'moves', verb: 'Moved' },
    ask: { one: 'question', many: 'questions', verb: 'Asked' },
    show: { one: 'request', many: 'requests', verb: 'Requested' },
    mcp: { one: 'MCP call', many: 'MCP calls', verb: 'Called' },
    other: { one: 'tool call', many: 'tool calls', verb: 'Used' },
};

export type Todo = { text: string; status: 'pending' | 'in_progress' | 'completed' };
export type Chip = { text: string; tone?: 'ok' | 'err' | 'warn' | 'info' };

export interface ToolView {
    kind: ToolKind;
    /** "Edited", "Ran", "Read"… */
    verb: string;
    /** What it was about: a path, a command, a pattern. */
    target: string;
    /** The MCP server, for an MCP call. */
    server?: string;
    chips: Chip[];
    command?: string;
    exitCode?: number | null;
    timedOut?: boolean;
    diff?: { removed: string[]; added: string[] };
    content?: string;
    todos?: Todo[];
}

const parse = (raw?: string): Record<string, unknown> => {
    if (!raw) return {};
    try {
        const value = JSON.parse(raw);
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch {
        return {};
    }
};

const text = (...values: unknown[]): string => values.find((value): value is string => typeof value === 'string' && value.length > 0) ?? '';
const lines = (value: string) => (value ? value.replace(/\r?\n$/, '').split(/\r?\n/) : []);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "src/a.ts" -> the full path is the target; a long path is cut from the left so the file name always shows. */
export const shortPath = (path: string, max = 64): string => (path.length <= max ? path : `…${path.slice(path.length - max + 1)}`);

function todosOf(input: Record<string, unknown>): Todo[] {
    const raw = input.todos ?? input.todoList;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry) => {
        const item = entry as Record<string, unknown> | null;
        const content = text(item?.content, item?.text, item?.title, item?.description);
        if (!content) return [];
        const status = item?.status === 'completed' || item?.status === 'done' ? 'completed' : item?.status === 'in_progress' || item?.status === 'in-progress' ? 'in_progress' : 'pending';
        return [{ text: content, status }];
    });
}

export function describeTool(tool: Pick<ToolPart, 'name' | 'input' | 'output' | 'isError' | 'status'>): ToolView {
    const kind = toolKind(tool.name);
    const input = parse(tool.input);
    const output = tool.output ?? '';
    const path = text(input.path, input.file_path, input.filePath, input.from);
    const view: ToolView = { kind, verb: LABEL[kind].verb, target: shortPath(path), chips: [] };

    if (kind === 'mcp') {
        const [, server = '', ...rest] = tool.name.split('__');
        view.server = server;
        view.verb = rest.join('__') || tool.name;
        view.target = text(input.query, input.url, input.path, input.name);
    } else if (kind === 'shell') {
        const command = text(input.command, input.cmd);
        view.command = command;
        view.target = command.replace(/\s+/g, ' ').trim().slice(0, 140);
        const exit = /^exit code (-?\d+)/m.exec(output);
        view.timedOut = /^\[timed out after/m.test(output);
        if (exit) {
            view.exitCode = Number(exit[1]);
            view.chips.push(view.exitCode === 0 ? { text: 'exit 0', tone: 'ok' } : { text: `exit ${view.exitCode}`, tone: 'err' });
        }
        if (view.timedOut) view.chips.push({ text: 'timed out', tone: 'err' });
    } else if (kind === 'edit') {
        const before = text(input.old_text, input.old_string, input.oldString);
        const after = typeof (input.new_text ?? input.new_string ?? input.newString) === 'string' ? String(input.new_text ?? input.new_string ?? input.newString) : '';
        if (before || after) {
            view.diff = { removed: lines(before), added: lines(after) };
            view.chips.push({ text: `+${view.diff.added.length} −${view.diff.removed.length}`, tone: 'warn' });
        }
    } else if (kind === 'write') {
        const content = typeof input.content === 'string' ? input.content : '';
        view.content = content;
        view.chips.push({ text: plural(lines(content).length, 'line'), tone: 'warn' });
    } else if (kind === 'read') {
        const start = Number(input.start_line ?? input.offset);
        const end = Number(input.end_line);
        if (Number.isFinite(start) && start > 0) view.chips.push({ text: Number.isFinite(end) && end > 0 ? `lines ${start}–${end}` : `from line ${start}`, tone: 'info' });
        else if (output && !tool.isError) view.chips.push({ text: plural(lines(output).length, 'line'), tone: 'info' });
    } else if (kind === 'search' || kind === 'find') {
        view.target = text(input.pattern, input.query);
        if (path && path !== '.') view.chips.push({ text: `in ${shortPath(path, 40)}` });
        if (output && !tool.isError) {
            const none = /^No (matches|files match)/.test(output.trim());
            view.chips.push(none ? { text: 'no results' } : { text: plural(lines(output).length, kind === 'search' ? 'match' : 'file', kind === 'search' ? 'matches' : 'files'), tone: 'info' });
        }
    } else if (kind === 'list') {
        view.target = path || '.';
    } else if (kind === 'plan') {
        view.todos = todosOf(input);
        const done = view.todos.filter((todo) => todo.status === 'completed').length;
        view.target = view.todos.length ? `${done} of ${view.todos.length} done` : '';
    } else if (kind === 'git') {
        view.verb = /diff/i.test(tool.name) ? 'Checked the diff' : 'Checked the status';
        view.target = path;
    } else if (kind === 'move') {
        view.target = `${shortPath(text(input.from), 30)} → ${shortPath(text(input.to), 30)}`;
    } else if (kind === 'ask') {
        view.target = '';
    } else if (kind === 'show') {
        view.verb = /access/.test(tool.name) ? 'Asked for access' : /context/.test(tool.name) ? 'Asked for context' : 'Showed a card';
        view.target = text(input.title);
    } else if (kind === 'other') {
        view.verb = tool.name;
        view.target = text(input.command, input.path, input.file_path, input.filePath, input.query, input.pattern, input.url).replace(/\s+/g, ' ').slice(0, 140);
    }
    return view;
}

/** "3 reads · 2 edits · 1 command": what a group of calls did, in the order the kinds first appear. */
export function groupSummary(tools: ReadonlyArray<Pick<ToolPart, 'name'>>): string {
    const counts = new Map<ToolKind, number>();
    for (const tool of tools) {
        const kind = toolKind(tool.name);
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return [...counts.entries()].map(([kind, count]) => `${count} ${count === 1 ? LABEL[kind].one : LABEL[kind].many}`).join(' · ');
}
