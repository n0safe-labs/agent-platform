// Runs harness-declared pre/post tool commands in the worker sandbox, with a hard timeout and a minimal
// environment. A failing hook is reported to the model as tool output; it never crashes the run.
import { execFile } from 'node:child_process';

export const MAX_HOOK_OUTPUT = 4000;

const SHELLS = new Set(['sh', 'bash', 'zsh']);

function restrictedEnv(source = process.env) {
    const keep = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR'];
    const out = {};
    for (const key of keep) if (source[key]) out[key] = source[key];
    return out;
}

/** Split a command into argv without invoking a shell. A leading shell name is honoured with `-c` for pipelines. */
export function commandArgv(command) {
    const parts = String(command ?? '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return null;
    if (SHELLS.has(parts[0])) return { file: parts[0], args: ['-c', String(command).trim()] };
    return { file: parts[0], args: parts.slice(1) };
}

/**
 * Run one hook. `run` is injectable so the selection and timeout behaviour can be tested without spawning.
 * Returns {ok, output, timedOut}.
 */
export function runHook(hook, { cwd = process.cwd(), env = process.env, run = defaultRun } = {}) {
    const argv = commandArgv(hook.command);
    if (!argv) return Promise.resolve({ ok: false, output: 'the hook has no command', timedOut: false });
    return run(argv.file, argv.args, { cwd, env: restrictedEnv(env), timeout: Math.min(120_000, Math.max(100, Number(hook.timeoutMs) || 30_000)) })
        .then((result) => {
            const output = `${String(result.stdout ?? '')}${String(result.stderr ?? '')}`.trim().slice(0, MAX_HOOK_OUTPUT);
            return { ok: result.code === 0, output, timedOut: false };
        })
        .catch((error) => ({
            ok: false,
            output: String(error?.killed ? `timed out after ${hook.timeoutMs}ms` : error?.message ?? error).slice(0, MAX_HOOK_OUTPUT),
            timedOut: Boolean(error?.killed),
        }));
}

function defaultRun(file, args, options) {
    return new Promise((resolve, reject) => {
        execFile(file, args, { ...options, maxBuffer: 1_000_000 }, (error, stdout, stderr) => {
            if (error) {
                reject(Object.assign(error, { stdout, stderr }));
                return;
            }
            resolve({ code: 0, stdout, stderr });
        });
    });
}

/** Run every matching hook in order; `before` stops at the first failure, `after` collects every output. */
export async function runHooks(hooks, event, tool, options = {}) {
    const results = [];
    for (const hook of hooks) {
        const result = await runHook(hook, options);
        results.push({ hook: hook.id, output: result.output, ok: result.ok });
        if (event === 'before_tool' && !result.ok) break;
    }
    return results;
}

/** The block appended to a tool's output; empty when every hook passed. */
export function renderHookReport(results) {
    if (!results.length) return '';
    const lines = results.map((result) => `- ${result.hook}: ${result.ok ? 'ok' : 'failed'}${result.output ? `\n${result.output}` : ''}`);
    return `\n\n[harness hook]\n${lines.join('\n')}`;
}
