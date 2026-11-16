// Self-critique: after the first answer, one critic pass compares the working-tree diff with the task. If it finds a
// blocking problem the agent gets one fix loop; the verdict is recorded as a living card on the job. Off by default so a
// run pays for the extra model call only when the platform asks for it.
import { execFile } from 'node:child_process';

export const CRITIQUE_MODES = ['off', 'auto', 'always'];

/** AGENT_SELF_CRITIQUE=off|auto|always -> mode. `auto` only runs when the working tree changed. */
export function readCritiqueMode(env = process.env) {
    const value = String(env.AGENT_SELF_CRITIQUE ?? '').trim().toLowerCase();
    return CRITIQUE_MODES.includes(value) ? value : 'off';
}

/**
 * Whether this run gets the pass: once, before the final answer, never on the wrap-up step. `always` runs even when the
 * diff is empty (a review-only change), `auto` needs something to check.
 */
export function shouldCritique(mode, { changedCount = 0, hasDiff = false, lastStep = false, alreadyCritiqued = false } = {}) {
    if (mode === 'off' || alreadyCritiqued || lastStep) return false;
    if (mode === 'always') return true;
    return mode === 'auto' && (changedCount > 0 || hasDiff);
}

/** The working-tree diff, bounded. Untracked files are not in it; the changed-file list still names them. */
export function collectDiff(root = process.cwd(), { maxChars = 24_000, timeoutMs = 20_000 } = {}) {
    return new Promise((resolve) => {
        execFile('git', ['diff', '--no-color', '--', '.'], { cwd: root, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
            if (error) return resolve('');
            const diff = String(stdout ?? '');
            resolve(diff.length > maxChars ? `${diff.slice(0, maxChars)}\n[diff truncated]` : diff);
        });
    });
}

export const CRITIC_SYSTEM = `You are a strict but fair code critic. You get a task and the diff the agent produced for it.
Judge ONLY whether the diff satisfies the task without a defect a reviewer would block:
- missing part of what the task asked for;
- a real correctness, security or data-loss bug in the change;
- tests or checks the change obviously breaks or that the task explicitly required.
Do not ask for style, naming, comments, extra features or a rewrite. If a concern is not something you would block a merge for, leave it out.
Answer with ONE JSON object and nothing else:
{"verdict":"pass"|"issues","summary":"one paragraph","issues":[{"severity":"critical"|"major"|"minor","title":"short","detail":"what is wrong and where","file":"path"}]}
Use an empty issues array for a pass.`;

/** The critic's user message: the task in full-ish, the diff bounded, and the agent's own summary for context. */
export function buildCritiquePrompt({ task, diff, summary = '', changed = [] } = {}) {
    return [
        '## Task',
        String(task ?? '').slice(0, 6_000),
        '',
        '## The agent\'s answer',
        String(summary ?? '').slice(0, 2_000) || '(no text)',
        '',
        changed.length ? `## Files the agent wrote\n${changed.slice(0, 40).map((file) => `- ${file}`).join('\n')}` : '',
        '',
        '## Diff',
        String(diff ?? '').trim() || '(the working tree shows no diff)',
    ].filter((line) => line !== null).join('\n');
}

const SEVERITIES = ['critical', 'major', 'minor'];
const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function firstObject(value) {
    const raw = String(value ?? '');
    const start = raw.indexOf('{');
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < raw.length; index++) {
        const char = raw[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') inString = true;
        else if (char === '{') depth += 1;
        else if (char === '}') {
            depth -= 1;
            if (depth === 0) {
                try {
                    return JSON.parse(raw.slice(start, index + 1));
                } catch {
                    return null;
                }
            }
        }
    }
    return null;
}

/** The critic's JSON, normalized and bounded; null when the answer cannot be read (recorded as an unavailable pass). */
export function parseCritique(raw) {
    const parsed = firstObject(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const issues = (Array.isArray(parsed.issues) ? parsed.issues : [])
        .map((entry) => {
            if (!entry || typeof entry !== 'object') return null;
            const title = text(entry.title, 200);
            const detail = text(entry.detail ?? entry.body ?? entry.description, 800);
            if (!title && !detail) return null;
            const severity = SEVERITIES.includes(entry.severity) ? entry.severity : 'minor';
            return { severity, title: title || detail.slice(0, 120), detail, ...(text(entry.file, 300) ? { file: text(entry.file, 300) } : {}) };
        })
        .filter(Boolean)
        .slice(0, 12);
    const blocking = issues.filter((issue) => issue.severity === 'critical' || issue.severity === 'major');
    return {
        verdict: parsed.verdict === 'issues' || issues.length ? 'issues' : 'pass',
        summary: text(parsed.summary, 1_200),
        issues,
        blocking: blocking.length,
    };
}

/** The note the agent gets for its one fix loop. Only blocking issues are listed. */
export function critiqueRepair(result) {
    const blocking = (result?.issues ?? []).filter((issue) => issue.severity === 'critical' || issue.severity === 'major');
    if (!blocking.length) return '';
    return [
        '[platform note: self-critique] A critic compared your diff with the task and found something a reviewer would block. You have one fix turn, then you answer again:',
        ...blocking.slice(0, 8).map((issue) => `- ${issue.severity.toUpperCase()} ${issue.title}${issue.file ? ` (${issue.file})` : ''}${issue.detail ? `: ${issue.detail}` : ''}`),
        'Fix these in the code, verify what you can, then answer. Do not widen the change or redo work that was already right.',
    ].join('\n');
}

/** The evidence card stored on the job: what the critic looked at and what it decided. */
export function critiqueCard(result, { mode = 'auto', diffChars = 0, changed = 0 } = {}) {
    const issues = (result?.issues ?? []).slice(0, 6).map((issue) => ({ severity: issue.severity, title: issue.title.slice(0, 160), ...(issue.detail ? { detail: issue.detail.slice(0, 300) } : {}), ...(issue.file ? { file: issue.file } : {}) }));
    const body = JSON.stringify({ mode, diffChars, changed, verdict: result?.verdict ?? 'unavailable', summary: (result?.summary ?? '').slice(0, 900), issues });
    return {
        key: 'self-critique',
        title: 'Self-critique',
        tone: !result ? 'warning' : result.blocking ? 'warning' : 'success',
        body: `Critic pass: ${result ? (result.blocking ? `${result.blocking} blocking issue${result.blocking === 1 ? '' : 's'}` : 'no blocking issue') : 'could not run'}. Diff ${diffChars} chars over ${changed} file${changed === 1 ? '' : 's'}.\n\n\`\`\`agent-critique\n${body}\n\`\`\``,
        facts: [
            { label: 'Verdict', value: result ? (result.blocking ? 'issues' : 'pass') : 'unavailable' },
            { label: 'Issues', value: String(result?.issues?.length ?? 0) },
            { label: 'Diff', value: `${diffChars} chars` },
        ],
    };
}
