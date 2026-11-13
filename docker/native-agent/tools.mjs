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
    // Credentials a person approved for this run (AGENT_GRANTED_SECRETS lists their names): available to commands, nothing else is.
    for (const key of String(source.AGENT_GRANTED_SECRETS ?? '').split(',')) {
        const name = key.trim();
        if (/^[A-Z][A-Z0-9_]{1,63}$/.test(name) && !name.startsWith('AGENT_') && source[name]) env[name] = source[name];
    }
    env.CI = env.CI ?? '1';
    env.GIT_TERMINAL_PROMPT = '0';
    return env;
}


/** git without a shell: arguments are an array, so nothing a model writes is ever parsed as shell or (before `--`) as an option. */
function git(args, { cwd, env, timeoutMs = 30_000 }) {
    return new Promise((resolve) => {
        const child = execFile('git', ['--no-pager', '-c', 'core.quotepath=false', ...args], { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...env, GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
            resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        });
        child.stdin?.end();
    });
}

const REV_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/@~^+-]*$/;
const SINCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 .:+-]{0,39}$/;

/** A ref or revision that cannot be read as an option and carries no revision-range or path syntax beyond the safe set. */
export function validRev(rev) {
    return typeof rev === 'string' && rev.length <= 200 && REV_PATTERN.test(rev) && !rev.includes('..');
}

const intArg = (value, name, { min = 1, max = 1_000_000, fallback } = {}) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (!Number.isInteger(value) || value < min || value > max) throw new ToolError(`${name} must be an integer between ${min} and ${max}`);
    return value;
};

const OUTLINE_LANGUAGES = {
    js: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts'],
    py: ['py', 'pyi'],
    go: ['go'],
    java: ['java', 'kt', 'scala'],
    cs: ['cs'],
    rb: ['rb'],
    rs: ['rs'],
    php: ['php'],
};
const MODS = '(?:(?:public|private|protected|internal|static|abstract|final|sealed|partial|override|virtual|async|synchronized|readonly|open|data|default|native)\\s+)';
const OUTLINE_RULES = {
    js: [
        ['class', /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/],
        ['function', /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/],
        ['function', /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=>/],
        ['type', /^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/],
        ['export', /^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/],
        ['export', /^\s*export\s+default\s+(?!class|function|async)([A-Za-z_$][\w$]*)/],
        ['method', /^\s{2,}(?:(?:public|private|protected|static|async|override|get|set|readonly)\s+)*([A-Za-z_$#][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{;=]+)?\{\s*$/],
    ],
    py: [
        ['class', /^\s*class\s+([A-Za-z_]\w*)/],
        ['function', /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/],
    ],
    go: [
        ['function', /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/],
        ['type', /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/],
        ['type', /^type\s+([A-Za-z_]\w*)\s/],
    ],
    java: [
        ['class', new RegExp(`^\\s*${MODS}*(?:class|interface|enum|record|object|trait)\\s+([A-Za-z_]\\w*)`)],
        ['function', new RegExp(`^\\s*${MODS}+(?:<[^>]+>\\s*)?[\\w<>\\[\\],.? ]+?\\s+([A-Za-z_]\\w*)\\s*\\([^;]*$`)],
        ['function', /^\s*(?:override\s+)?(?:private\s+|protected\s+|internal\s+)?fun\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)/],
        ['function', /^\s*(?:override\s+)?def\s+([A-Za-z_]\w*)/],
    ],
    cs: [
        ['class', new RegExp(`^\\s*${MODS}*(?:class|interface|enum|record|struct)\\s+([A-Za-z_]\\w*)`)],
        ['function', new RegExp(`^\\s*${MODS}+(?:<[^>]+>\\s*)?[\\w<>\\[\\],.? ]+?\\s+([A-Za-z_]\\w*)\\s*\\([^;]*$`)],
    ],
    rb: [
        ['class', /^\s*(?:class|module)\s+([\w:]+)/],
        ['function', /^\s*def\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)/],
    ],
    rs: [
        ['function', /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/],
        ['type', /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union|mod|type)\s+([A-Za-z_]\w*)/],
        ['impl', /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+([^{]+?)\s*\{?\s*$/],
    ],
    php: [
        ['class', /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/],
        ['function', /^\s*(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+&?([A-Za-z_]\w*)/],
    ],
};
const NOT_SYMBOLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'function', 'with', 'do', 'try', 'new', 'await', 'typeof', 'throw', 'foreach', 'when', 'using', 'lock']);

export function outlineLanguage(file) {
    const ext = path.extname(String(file)).slice(1).toLowerCase();
    return Object.keys(OUTLINE_LANGUAGES).find((language) => OUTLINE_LANGUAGES[language].includes(ext)) ?? null;
}

/** Symbols of a source text by regex heuristics: [{line, kind, name, text}] in file order. Not a parser: a map, not a promise. */
export function outlineSource(text, language) {
    const rules = OUTLINE_RULES[language];
    if (!rules) return [];
    const out = [];
    const lines = String(text).split('\n');
    for (let index = 0; index < lines.length && out.length < 500; index++) {
        const line = lines[index];
        if (line.length > 400) continue;
        for (const [kind, pattern] of rules) {
            const match = pattern.exec(line);
            if (!match || NOT_SYMBOLS.has(match[1])) continue;
            // An exported arrow function matches both the function and the export rule: first rule wins.
            out.push({ line: index + 1, kind, name: match[1], text: line.trimEnd() });
            break;
        }
    }
    return out;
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
            name: 'git_log',
            description: 'Commit history (read-only): hash, date, author, subject. Optionally for one path, limited to `limit` commits (max 30) and a `since` date such as "2 weeks ago" or "2024-01-01".',
            parameters: { type: 'object', properties: { path: { type: 'string' }, limit: { type: 'integer' }, since: { type: 'string' } } },
        },
        {
            name: 'git_show',
            description: 'One commit (read-only): message, the per-file stat and the patch, optionally for one path. rev is a hash, branch, tag or HEAD~2.',
            parameters: { type: 'object', properties: { rev: { type: 'string' }, path: { type: 'string' } }, required: ['rev'] },
        },
        {
            name: 'git_blame',
            description: 'Who last changed each line of a file (read-only), optionally for the lines start..end (at most 400 lines; default the first 200).',
            parameters: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer' }, end: { type: 'integer' } }, required: ['path'] },
        },
        {
            name: 'read_many_files',
            description: 'Read up to 12 text files in one call, each cut to max_chars_each characters (default 4000, at most 20000). Use read_file with a line range for the rest of a large file.',
            parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, maxItems: 12 }, max_chars_each: { type: 'integer' } }, required: ['paths'] },
        },
        {
            name: 'outline',
            description: 'The symbols of a source file with line numbers (classes, functions, methods, types, exports) for js/ts, py, go, java/kt, cs, rb, rs and php. Heuristic, not a parser. Cheaper than reading the whole file.',
            parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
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

        async git_log(args) {
            const limit = intArg(args.limit, 'limit', { min: 1, max: 30, fallback: 15 });
            const extra = [];
            if (args.since !== undefined && args.since !== '') {
                if (typeof args.since !== 'string' || !SINCE_PATTERN.test(args.since)) throw new ToolError('since must look like "2024-01-01" or "2 weeks ago"');
                extra.push(`--since=${args.since}`);
            }
            const target = args.path ? (await confine(root, args.path)).relative : '.';
            const result = await git(['log', '--no-color', '--date=short', '--format=%h %ad %an: %s', `--max-count=${limit}`, ...extra, '--', target], { cwd: root, env });
            if (result.code !== 0) throw new ToolError(truncate(result.stderr.trim() || 'git log failed', 500));
            return truncate(result.stdout.trim() || 'No commits');
        },

        async git_show(args) {
            if (!validRev(args.rev)) throw new ToolError('rev must be a hash, branch, tag or relative ref like HEAD~2');
            const paths = args.path ? [(await confine(root, args.path)).relative] : [];
            const result = await git(['show', '--no-color', '--no-ext-diff', '--no-textconv', '--stat', '--patch', '--format=%h %ad %an%n%s%n%n%b', '--date=short', args.rev, '--', ...paths], { cwd: root, env });
            if (result.code !== 0) throw new ToolError(truncate(result.stderr.trim() || 'git show failed', 500));
            return truncate(result.stdout.trim() || 'Nothing to show');
        },

        async git_blame(args) {
            const { relative, resolved } = await confine(root, args.path);
            const stat = await fs.stat(resolved).catch(() => null);
            if (!stat?.isFile()) throw new ToolError('Not a file');
            const start = intArg(args.start, 'start', { fallback: 1 });
            const end = intArg(args.end, 'end', { fallback: start + 199 });
            if (end < start) throw new ToolError('end must not be before start');
            if (end - start >= 400) throw new ToolError('At most 400 lines at a time');
            const result = await git(['blame', '--date=short', '-L', `${start},${end}`, '--', relative], { cwd: root, env });
            if (result.code !== 0) throw new ToolError(truncate(result.stderr.trim() || 'git blame failed', 500));
            return truncate(result.stdout.trimEnd() || 'No lines');
        },

        async read_many_files(args) {
            if (!Array.isArray(args.paths) || !args.paths.length) throw new ToolError('paths must be a non-empty list');
            if (args.paths.length > 12) throw new ToolError('At most 12 files at a time');
            const each = intArg(args.max_chars_each, 'max_chars_each', { min: 200, max: 20_000, fallback: 4000 });
            const parts = [];
            for (const input of args.paths) {
                try {
                    const { resolved, relative } = await confine(root, input);
                    const stat = await fs.stat(resolved);
                    if (!stat.isFile()) throw new ToolError('Not a file');
                    const handle = await fs.open(resolved, 'r');
                    let text;
                    try {
                        const buffer = Buffer.alloc(Math.min(stat.size, each * 4));
                        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
                        text = buffer.subarray(0, bytesRead).toString('utf8');
                    } finally {
                        await handle.close();
                    }
                    if (text.includes('\0')) throw new ToolError('Binary file');
                    const cut = text.length > each || stat.size > Buffer.byteLength(text);
                    parts.push(`=== ${relative} ===\n${text.slice(0, each)}${cut ? `\n... [cut at ${each} characters of ${stat.size} bytes; read_file with start_line/end_line for more]` : ''}`);
                } catch (error) {
                    parts.push(`=== ${String(input).slice(0, 200)} ===\n[${error instanceof ToolError ? error.message : error?.code === 'ENOENT' ? 'No such file' : 'Could not be read'}]`);
                }
            }
            return truncate(parts.join('\n\n'), 100_000);
        },

        async outline(args) {
            const { resolved, relative } = await confine(root, args.path);
            const stat = await fs.stat(resolved).catch(() => null);
            if (!stat?.isFile()) throw new ToolError('Not a file');
            const language = outlineLanguage(relative);
            if (!language) throw new ToolError('No outline for this file type (supported: js/ts, py, go, java/kt, cs, rb, rs, php); use read_file or search');
            if (stat.size > MAX_READ_BYTES) throw new ToolError(`File is ${stat.size} bytes; too large to outline`);
            const text = await fs.readFile(resolved, 'utf8');
            if (text.includes('\0')) throw new ToolError('Binary file');
            const symbols = outlineSource(text, language);
            if (!symbols.length) return `${relative}: no symbols found (${text.split('\n').length} lines)`;
            const indentOf = (line) => (/^\s*/.exec(line)[0].replace(/\t/g, '    ').length >> 1);
            return truncate(`${relative} (${text.split('\n').length} lines)\n${symbols.map((symbol) => `${symbol.line}: ${'  '.repeat(Math.min(indentOf(symbol.text), 6))}${symbol.kind} ${symbol.name}`).join('\n')}`);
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
