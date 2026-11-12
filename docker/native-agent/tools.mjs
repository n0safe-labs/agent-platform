// Tools of the native agent. They run INSIDE the hardened worker container, confined to the checkout:
// file tools resolve every path under the workspace (no escapes through `..` or symlinks), never touch `.git`,
// and never write to the read-only reference checkouts in `.scope`. `run_command` is the one escape hatch an agent
// needs (tests, builds); its blast radius is the container (no capabilities, resource limits, no GitHub credentials).
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const MAX_OUTPUT = 20_000;
const MAX_READ_BYTES = 400_000;

export function truncate(text, limit = MAX_OUTPUT) {
    if (text.length <= limit) return text;
    return `${text.slice(0, limit)}\n... [truncated ${text.length - limit} characters]`;
}

export class ToolError extends Error {}

/** Resolve a user-supplied path inside the workspace, following symlinks so a link cannot lead outside. */
export async function confine(root, input, { write = false } = {}) {
    if (typeof input !== 'string' || input.includes('\0')) throw new ToolError('Invalid path');
    const rootReal = await fs.realpath(root);
    const absolute = path.resolve(rootReal, input);
    // Resolve the deepest existing ancestor (the target may not exist yet when writing).
    let existing = absolute;
    const missing = [];
    for (;;) {
        try {
            existing = await fs.realpath(existing);
            break;
        } catch {
            const parent = path.dirname(existing);
            if (parent === existing) throw new ToolError('Invalid path');
            missing.unshift(path.basename(existing));
            existing = parent;
        }
    }
    const resolved = path.join(existing, ...missing);
    if (resolved !== rootReal && !resolved.startsWith(rootReal + path.sep)) throw new ToolError('Path is outside the workspace');
    const relative = path.relative(rootReal, resolved);
    const segments = relative.split(path.sep);
    const first = segments[0];
    // Writable repositories under .repos/ carry their own .git: off limits at any depth.
    if (segments.includes('.git')) throw new ToolError('The .git directory is off limits');
    if (write && first === '.scope') throw new ToolError('Reference checkouts in .scope are read-only');
    return { resolved, relative: relative || '.' };
}

function run(command, { cwd, timeoutMs, env }) {
    return new Promise((resolve) => {
        const child = execFile('/bin/bash', ['-lc', command], { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env }, (error, stdout, stderr) => {
            const timedOut = Boolean(error && error.killed);
            resolve({
                code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
                timedOut,
                output: truncate(`${stdout}${stderr ? `\n[stderr]\n${stderr}` : ''}`),
            });
        });
        child.stdin?.end();
    });
}

/** Environment for commands: no model credentials, no tokens. */
export function commandEnv(source = process.env) {
    const allowed = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'NODE_ENV', 'CI'];
    const env = {};
    for (const key of allowed) if (source[key]) env[key] = source[key];
    env.CI = env.CI ?? '1';
    env.GIT_TERMINAL_PROMPT = '0';
    return env;
}

/** Tools that change files: not offered to a read-only run (a review, a triage). */
export const WRITE_TOOLS = ['write_file', 'replace_in_file', 'delete_file', 'move_file'];

const TODO_STATES = ['pending', 'in_progress', 'completed'];

/**
 * @param {{root: string, env?: object, readOnly?: boolean, enabled?: string[] | null}} options
 *   readOnly: leave out the tools that change files. enabled: only these tools (by their own names), when given.
 */
export function createTools({ root, env = commandEnv(), readOnly = false, enabled = null }) {
    const definitions = [
        {
            name: 'list_files',
            description: 'List files and directories under a path (default: the workspace root). Directories end with "/".',
            parameters: { type: 'object', properties: { path: { type: 'string' } } },
        },
        {
            name: 'read_file',
            description: 'Read a text file. Use start_line/end_line (1-based) for a slice of a large file.',
            parameters: {
                type: 'object',
                properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } },
                required: ['path'],
            },
        },
        {
            name: 'search',
            description: 'Search file contents with a regular expression (ripgrep/grep). Returns matching lines with file and line number.',
            parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] },
        },
        {
            name: 'write_file',
            description: 'Create or overwrite a file with the given content. Parent directories are created.',
            parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
        },
        {
            name: 'replace_in_file',
            description: 'Replace one exact occurrence of old_text with new_text in a file. Fails if old_text is missing or ambiguous.',
            parameters: {
                type: 'object',
                properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
                required: ['path', 'old_text', 'new_text'],
            },
        },
        {
            name: 'run_command',
            description: 'Run a shell command in the workspace (tests, builds, formatters). Default timeout 120s, maximum 600s. Do not run git commit/push: the platform collects your changes itself.',
            parameters: { type: 'object', properties: { command: { type: 'string' }, timeout_seconds: { type: 'integer' } }, required: ['command'] },
        },
        {
            name: 'find_files',
            description: 'Find files by name pattern (for example "*.test.ts" or "package.json"), anywhere under a path (default: the workspace). Returns at most 200 paths.',
            parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] },
        },
        {
            name: 'delete_file',
            description: 'Delete one file (never a directory).',
            parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
        {
            name: 'move_file',
            description: 'Move or rename a file. Fails when the destination already exists.',
            parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
        },
        {
            name: 'git_status',
            description: 'Which files you changed so far (read-only: git status --short).',
            parameters: { type: 'object', properties: {} },
        },
        {
            name: 'git_diff',
            description: 'The changes you made so far as a diff (read-only), optionally for one path. Use it to review your own work before finishing.',
            parameters: { type: 'object', properties: { path: { type: 'string' }, stat_only: { type: 'boolean', description: 'Only the per-file summary.' } } },
        },
        {
            name: 'todo_write',
            description:
                'Keep a short plan for a task with several steps. Send the WHOLE list every time (it replaces the previous one): each item has content and a status (pending, in_progress, completed). ' +
                'Keep exactly one item in_progress, mark items completed as soon as they are done. The people following the session see it as a live checklist. Skip it for a one-step task.',
            parameters: {
                type: 'object',
                properties: {
                    todos: {
                        type: 'array',
                        maxItems: 30,
                        items: { type: 'object', properties: { content: { type: 'string' }, status: { type: 'string', enum: TODO_STATES } }, required: ['content', 'status'] },
                    },
                },
                required: ['todos'],
            },
        },
    ];

    const handlers = {
        async list_files(args) {
            const { resolved, relative } = await confine(root, args.path ?? '.');
            const entries = await fs.readdir(resolved, { withFileTypes: true });
            const names = entries
                .filter((entry) => entry.name !== '.git')
                .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
                .sort();
            return `${relative}:\n${names.slice(0, 500).join('\n')}${names.length > 500 ? `\n... ${names.length - 500} more` : ''}`;
        },

        async read_file(args) {
            const { resolved } = await confine(root, args.path);
            const stat = await fs.stat(resolved);
            if (!stat.isFile()) throw new ToolError('Not a file');
            if (stat.size > MAX_READ_BYTES && !args.start_line) throw new ToolError(`File is ${stat.size} bytes; read it in slices with start_line/end_line`);
            const text = await fs.readFile(resolved, 'utf8');
            if (text.includes('\0')) throw new ToolError('Binary file');
            if (!args.start_line && !args.end_line) return truncate(text);
            const lines = text.split('\n');
            const start = Math.max(1, Number(args.start_line) || 1);
            const end = Math.min(lines.length, Number(args.end_line) || start + 199);
            return truncate(lines.slice(start - 1, end).map((line, index) => `${start + index}: ${line}`).join('\n'));
        },

        async search(args) {
            if (typeof args.pattern !== 'string' || !args.pattern) throw new ToolError('pattern is required');
            const { relative } = await confine(root, args.path ?? '.');
            const result = await run(
                `(command -v rg >/dev/null && rg -n --no-heading --max-count 50 --glob '!.git' -e "$PATTERN" -- "$TARGET") || grep -rnE --exclude-dir=.git -m 50 -e "$PATTERN" -- "$TARGET"`,
                { cwd: root, timeoutMs: 30_000, env: { ...env, PATTERN: args.pattern, TARGET: relative } },
            );
            return result.output.trim() || 'No matches';
        },

        async write_file(args) {
            if (typeof args.content !== 'string') throw new ToolError('content must be a string');
            const { resolved, relative } = await confine(root, args.path, { write: true });
            await fs.mkdir(path.dirname(resolved), { recursive: true });
            await fs.writeFile(resolved, args.content);
            return `Wrote ${relative} (${args.content.length} characters)`;
        },

        async replace_in_file(args) {
            const { resolved, relative } = await confine(root, args.path, { write: true });
            const text = await fs.readFile(resolved, 'utf8');
            if (typeof args.old_text !== 'string' || !args.old_text) throw new ToolError('old_text is required');
            const count = text.split(args.old_text).length - 1;
            if (count === 0) throw new ToolError('old_text was not found');
            if (count > 1) throw new ToolError(`old_text matches ${count} places; include more context to make it unique`);
            await fs.writeFile(resolved, text.replace(args.old_text, () => String(args.new_text ?? '')));
            return `Edited ${relative}`;
        },

        async find_files(args) {
            if (typeof args.pattern !== 'string' || !args.pattern.trim()) throw new ToolError('pattern is required');
            const { relative } = await confine(root, args.path ?? '.');
            const result = await run(
                `((command -v rg >/dev/null && rg --files --glob '!.git' --glob "$PATTERN" -- "$TARGET") || find "$TARGET" -path '*/.git' -prune -o -type f -name "$PATTERN" -print) | head -n 200`,
                { cwd: root, timeoutMs: 30_000, env: { ...env, PATTERN: args.pattern.trim(), TARGET: relative } },
            );
            return result.output.trim() || 'No files match';
        },

        async delete_file(args) {
            const { resolved, relative } = await confine(root, args.path, { write: true });
            const stat = await fs.lstat(resolved).catch(() => null);
            if (!stat) throw new ToolError('No such file');
            if (stat.isDirectory()) throw new ToolError('That is a directory: delete its files one by one');
            await fs.rm(resolved);
            return `Deleted ${relative}`;
        },

        async move_file(args) {
            const from = await confine(root, args.from, { write: true });
            const to = await confine(root, args.to, { write: true });
            const stat = await fs.lstat(from.resolved).catch(() => null);
            if (!stat || stat.isDirectory()) throw new ToolError('Move a file that exists (directories are not supported)');
            if (await fs.lstat(to.resolved).then(() => true, () => false)) throw new ToolError(`${to.relative} already exists`);
            await fs.mkdir(path.dirname(to.resolved), { recursive: true });
            await fs.rename(from.resolved, to.resolved);
            return `Moved ${from.relative} to ${to.relative}`;
        },

        async git_status() {
            const result = await run('git status --short | head -n 200', { cwd: root, timeoutMs: 30_000, env });
            return result.output.trim() || 'No changes yet';
        },

        async git_diff(args) {
            const target = args.path ? (await confine(root, args.path)).relative : '.';
            const result = await run(`git diff ${args.stat_only ? '--stat ' : ''}-- "$TARGET"`, { cwd: root, timeoutMs: 30_000, env: { ...env, TARGET: target } });
            return result.output.trim() || 'No changes yet (new, untracked files show in git_status, not here)';
        },

        async todo_write(args) {
            const list = Array.isArray(args.todos) ? args.todos : [];
            const todos = list
                .map((entry) => ({ content: String(entry?.content ?? '').trim().slice(0, 300), status: TODO_STATES.includes(entry?.status) ? entry.status : 'pending' }))
                .filter((entry) => entry.content)
                .slice(0, 30);
            if (!todos.length) throw new ToolError('Send at least one todo with content and a status');
            const done = todos.filter((entry) => entry.status === 'completed').length;
            return {
                output: `Plan saved: ${done} of ${todos.length} done${todos.some((entry) => entry.status === 'in_progress') ? '' : '. Mark the step you are working on as in_progress.'}`,
                card: {
                    key: 'plan',
                    title: 'Plan',
                    tone: done === todos.length ? 'success' : 'info',
                    progress: { done, total: todos.length },
                    checklist: todos.map((entry) => ({ text: entry.content, done: entry.status === 'completed', active: entry.status === 'in_progress' })),
                },
            };
        },

        async run_command(args) {
            if (typeof args.command !== 'string' || !args.command.trim()) throw new ToolError('command is required');
            const seconds = Math.min(600, Math.max(1, Number(args.timeout_seconds) || 120));
            const result = await run(args.command, { cwd: root, timeoutMs: seconds * 1000, env });
            return `${result.timedOut ? `[timed out after ${seconds}s]\n` : ''}exit code ${result.code}\n${result.output}`;
        },
    };

    // Which tools this run has: a subset when asked for, and never the file-changing ones when read-only.
    const allowed = (name) => (!readOnly || !WRITE_TOOLS.includes(name)) && (!enabled?.length || enabled.includes(name));
    for (const name of Object.keys(handlers)) if (!allowed(name)) delete handlers[name];
    const offered = definitions.filter((definition) => handlers[definition.name]);

    return {
        definitions: offered.map((definition) => ({ type: 'function', function: definition })),
        names: Object.keys(handlers),
        /** Never throws: a tool failure is information for the model, not a crash. */
        async call(name, rawArguments) {
            const handler = handlers[name];
            if (!handler) return { ok: false, output: `Unknown tool "${name}"` };
            let args;
            try {
                args = typeof rawArguments === 'string' && rawArguments.trim() ? JSON.parse(rawArguments) : (rawArguments ?? {});
            } catch {
                return { ok: false, output: 'Arguments are not valid JSON' };
            }
            try {
                const result = await handler(args);
                // A handler returns text, or text plus a card to show in the session (the plan).
                return typeof result === 'string' ? { ok: true, output: result } : { ok: true, output: result.output, ...(result.card ? { card: result.card } : {}) };
            } catch (error) {
                return { ok: false, output: error instanceof ToolError ? error.message : `Tool failed: ${error?.code ?? error?.message ?? 'error'}` };
            }
        },
    };
}
