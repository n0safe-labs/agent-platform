// Targeted verification checks: infer which existing project command (test, typecheck, lint) covers the files that
// changed, run at most two of them and report the result. Never installs, never edits, never throws.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { discoverProjectCommands } from './project-info.mjs';

const INSTALL = /(^|[\s;&|])((npm|pnpm|yarn|bun)\s+(install|add|ci|update)|pip3?\s+install|poetry\s+(add|install)|uv\s+(add|sync)|go\s+get|composer\s+(require|install)|bundle\s+install)(\s|$)/i;
const CHECK_KINDS = new Set(['test', 'typecheck', 'lint']);
const dirOf = (file) => path.posix.dirname(String(file).replace(/\\/g, '/').replace(/^\.\//, ''));

/** The project commands most likely to cover `changed` (files), best first, at most `max`; installs are never chosen. */
export function selectChecks(commands, changed, { max = 2 } = {}) {
    const dirs = [...new Set((changed ?? []).map(dirOf).filter((dir) => dir && dir !== '.'))];
    const ranked = [];
    for (const entry of commands ?? []) {
        if (!entry || !CHECK_KINDS.has(entry.kind) || typeof entry.command !== 'string') continue;
        if (entry.where?.startsWith('ci:') || INSTALL.test(entry.command)) continue;
        const where = !entry.where || entry.where === '.' ? '.' : entry.where;
        const covers = dirs.some((dir) => dir === where || dir.startsWith(`${where}/`) || where.startsWith(`${dir}/`));
        const score = (covers ? 20 : 0) + (entry.kind === 'test' ? 10 : 0) + (where === '.' ? 2 : 0);
        ranked.push({ entry, score });
    }
    ranked.sort((left, right) => right.score - left.score);
    const seen = new Set();
    const chosen = [];
    for (const { entry } of ranked) {
        if (seen.has(entry.command)) continue;
        seen.add(entry.command);
        chosen.push(entry);
        if (chosen.length >= Math.max(0, max)) break;
    }
    return chosen;
}

const safeEnv = (source = process.env) => {
    const out = { CI: '1', GIT_TERMINAL_PROMPT: '0' };
    for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'NODE_ENV']) if (source[key]) out[key] = source[key];
    return out;
};

const shell = (command, { root, env, timeoutMs }) => new Promise((resolve) => {
    const child = execFile('/bin/bash', ['-lc', command], { cwd: root, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env }, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({ code, timedOut: Boolean(error?.killed), output: `${stdout ?? ''}${stderr ? `\n[stderr]\n${stderr}` : ''}`.slice(0, 20_000) });
    });
    child.stdin?.end();
});

/**
 * Runs the selected checks sequentially, at most `max`. `discovery` may be passed (already discovered); `run` is
 * injectable for tests. The report is bounded; a check that is not allowed to run is skipped, not run.
 */
export async function runTargetedChecks({ root = process.cwd(), changed = [], discovery = null, max = 2, timeoutMs = 120_000, env = safeEnv(), run = shell } = {}) {
    const commands = discovery ?? await discoverProjectCommands(root);
    const selected = selectChecks(commands?.commands ?? [], changed, { max });
    const results = [];
    for (const entry of selected) {
        if (INSTALL.test(entry.command)) continue;
        const result = await run(entry.command, { root, env, timeoutMs });
        results.push({ command: entry.command, kind: entry.kind, where: entry.where, ...result });
    }
    return { selected, results };
}

/** One bounded note for the model: what ran, how it ended and the tail of what it printed. */
export function renderTargetedChecks({ results = [] }, { maxOutput = 600 } = {}) {
    if (!results.length) return '';
    const lines = ['Targeted checks the platform ran on your changed files (no dependencies were installed):'];
    for (const result of results) {
        const tail = String(result.output ?? '').trim().split('\n').slice(-8).join('\n').slice(-maxOutput);
        lines.push(`- \`${result.command}\` → ${result.timedOut ? 'timed out' : `exit ${result.code}`}${tail ? `\n${tail.split('\n').map((line) => `  ${line}`).join('\n')}` : ' (no output)'}`);
    }
    return lines.join('\n');
}
