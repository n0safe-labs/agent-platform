// Per-turn change summary: the working tree as git sees it, injected so the agent does not re-read files it already
// changed. Pure render + one bounded git call; the loop owns when it is refreshed and where it is placed.
import { execFile } from 'node:child_process';

const clip = (text, max) => {
    const value = String(text ?? '');
    return value.length > max ? `${value.slice(0, max)}…` : value;
};

/** The note injected into the conversation; '' when nothing changed. Bounded in files, stat lines and characters. */
export function renderChangeSummary({ entries = [], stat = '' } = {}, { maxFiles = 15, maxStatLines = 20, maxChars = 1600 } = {}) {
    const changed = Array.isArray(entries) ? entries : [];
    const statText = String(stat ?? '').trim();
    if (!changed.length && !statText) return '';
    const lines = ['[platform note] Working tree changes so far (read from git, not from your memory; do not re-read these files blindly):'];
    for (const entry of changed.slice(0, maxFiles)) lines.push(`- \`${entry.status ?? '?'}\` ${entry.path}`);
    if (changed.length > maxFiles) lines.push(`- … and ${changed.length - maxFiles} more`);
    if (statText) {
        const statLines = statText.split('\n').slice(0, maxStatLines);
        lines.push('', 'diff stat:', ...statLines.map((line) => `  ${line}`));
    }
    return clip(lines.join('\n'), maxChars);
}

/**
 * `git diff HEAD --stat` of the working tree (staged and unstaged), clipped. '' when git fails or nothing is tracked.
 * The runner is injectable for tests.
 */
export function gitDiffStat(root, { timeoutMs = 10_000, run = defaultRun, env = { PATH: process.env.PATH, HOME: process.env.HOME } } = {}) {
    return new Promise((resolve) => {
        run('git', ['--no-pager', 'diff', 'HEAD', '--stat'], { cwd: root, timeout: timeoutMs, env: { ...env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout) => {
            resolve(error ? '' : clip(String(stdout ?? '').trim(), 4000));
        });
    });
}

function defaultRun(file, args, options, callback) {
    const child = execFile(file, args, { ...options, maxBuffer: 1024 * 1024 }, callback);
    child.stdin?.end();
}
