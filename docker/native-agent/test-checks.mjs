// Targeted verification checks: map the files that changed to the project commands (test, typecheck, lint) most likely to
// cover them, run at most three and report the result, the confidence and what was skipped. Never installs, never edits,
// never throws.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { discoverProjectCommands } from './project-info.mjs';

const INSTALL = /(^|[\s;&|])((npm|pnpm|yarn|bun)\s+(install|add|ci|update)|pip3?\s+install|poetry\s+(add|install)|uv\s+(add|sync)|go\s+get|composer\s+(require|install)|bundle\s+install)(\s|$)/i;
const CHECK_KINDS = new Set(['test', 'typecheck', 'lint']);
const CONFIDENCE = { high: 3, medium: 2, low: 1, none: 0 };
const dirOf = (file) => path.posix.dirname(String(file).replace(/\\/g, '/').replace(/^\.\//, ''));

const isTestPath = (where) => /(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/i.test(where ?? '');

/**
 * The best checks for the changed files (most likely first, at most `max`), each with a confidence and its reasons, plus
 * everything that was considered and skipped. `where` is the package/directory a command runs in.
 */
export function planTestImpact(commands, changed, { max = 3 } = {}) {
    const dirs = [...new Set((changed ?? []).map(dirOf).filter((dir) => dir && dir !== '.'))];
    const ranked = [];
    const skipped = [];
    for (const entry of commands ?? []) {
        if (!entry || typeof entry.command !== 'string' || !entry.command.trim()) continue;
        const where = !entry.where || entry.where === '.' ? '.' : entry.where;
        if (entry.where?.startsWith('ci:') || INSTALL.test(entry.command) || !CHECK_KINDS.has(entry.kind)) {
            skipped.push({ command: entry.command, kind: entry.kind ?? 'unknown', reason: entry.where?.startsWith('ci:') ? 'CI-only guess' : INSTALL.test(entry.command) ? 'installs dependencies' : 'not a test/typecheck/lint command' });
            continue;
        }
        const covers = dirs.some((dir) => dir === where || dir.startsWith(`${where}/`) || where.startsWith(`${dir}/`));
        const exact = where === '.' ? covers : dirs.some((dir) => dir === where || dir.startsWith(`${where}/`));
        const testish = entry.kind === 'test';
        const score = (covers ? 20 : 0) + (exact ? 4 : 0) + (testish ? 10 : 0) + (isTestPath(where) ? 2 : 0) + (where === '.' ? 2 : 0);
        const confidence = covers && exact && testish ? 'high' : covers || (testish && (isTestPath(where) || dirs.length === 0)) ? 'medium' : 'low';
        ranked.push({
            entry,
            score,
            confidence,
            reasons: [
                covers ? `covers a changed directory (${where})` : 'the whole repository',
                exact ? 'nearest package' : 'a parent or unrelated package',
                testish ? 'runs tests' : entry.kind,
            ],
        });
    }
    ranked.sort((left, right) => right.score - left.score || CONFIDENCE[right.confidence] - CONFIDENCE[left.confidence]);
    const seen = new Set();
    const checks = [];
    for (const { entry, score, confidence, reasons } of ranked) {
        if (seen.has(entry.command)) {
            skipped.push({ command: entry.command, kind: entry.kind, reason: 'duplicate command' });
            continue;
        }
        seen.add(entry.command);
        if (checks.length >= Math.max(0, max)) {
            skipped.push({ command: entry.command, kind: entry.kind, reason: `over the ${Math.max(0, max)}-check cap` });
            continue;
        }
        checks.push({ command: entry.command, kind: entry.kind, where: entry.where, score, confidence, reasons });
    }
    return { checks, skipped };
}

/** The commands only, kept for callers (and tests) that do not need the analysis. */
export function selectChecks(commands, changed, { max = 3 } = {}) {
    return planTestImpact(commands, changed, { max }).checks;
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
 * Runs the selected checks sequentially, at most `max` (default 3). `discovery` may be passed (already discovered); `run`
 * is injectable for tests. A command that would install is skipped, never run.
 */
export async function runTargetedChecks({ root = process.cwd(), changed = [], discovery = null, max = 3, timeoutMs = 120_000, env = safeEnv(), run = shell } = {}) {
    const commands = discovery ?? await discoverProjectCommands(root);
    const plan = planTestImpact(commands?.commands ?? [], changed, { max });
    const results = [];
    for (const entry of plan.checks) {
        if (INSTALL.test(entry.command)) continue;
        const result = await run(entry.command, { root, env, timeoutMs });
        results.push({ command: entry.command, kind: entry.kind, where: entry.where, confidence: entry.confidence, ...result });
    }
    const confidence = results.length ? results.reduce((worst, result) => (CONFIDENCE[result.confidence] < CONFIDENCE[worst] ? result.confidence : worst), 'high') : 'none';
    return { selected: plan.checks, results, skipped: plan.skipped, confidence };
}

/** One bounded note for the model: what ran, how it ended and the tail of what it printed, plus confidence and skips. */
export function renderTargetedChecks({ results = [], skipped = [], confidence = 'none' }, { maxOutput = 600 } = {}) {
    if (!results.length && !skipped.length) return '';
    const lines = results.length
        ? [`Targeted checks the platform ran on your changed files (no dependencies were installed; confidence: ${confidence}):`]
        : ['The platform found no targeted check it could run on your changed files (no dependencies were installed).'];
    for (const result of results) {
        const tail = String(result.output ?? '').trim().split('\n').slice(-8).join('\n').slice(-maxOutput);
        lines.push(`- \`${result.command}\` → ${result.timedOut ? 'timed out' : `exit ${result.code}`}${tail ? `\n${tail.split('\n').map((line) => `  ${line}`).join('\n')}` : ' (no output)'}`);
    }
    if (skipped.length) lines.push(`Skipped: ${skipped.slice(0, 6).map((entry) => `${entry.command} (${entry.reason})`).join('; ')}.`);
    return lines.join('\n');
}
