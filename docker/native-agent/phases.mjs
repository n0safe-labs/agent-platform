// Phases around the agent's own run, chosen from how hard the task is (the controller sets AGENT_PHASES):
//   advisor   a read-only agent reads the repository first and proposes a plan and the risks;
//   verifier  a read-only agent reviews the finished change against the ticket. A real problem gets ONE fix round.
// Both are separate loops with their own system prompt and a toolbox that cannot change anything, so "read-only" is a fact
// about the tools, not a request in a prompt. Neither can fail the job: a phase that breaks is reported and skipped.

export const ADVISOR_TOOLS = ['list_files', 'read_file', 'search', 'find_files', 'git_status', 'git_diff'];

export function parsePhases(raw) {
    const known = new Set(['advisor', 'verifier']);
    return new Set(String(raw ?? '').split(',').map((entry) => entry.trim()).filter((entry) => known.has(entry)));
}

export const ADVISOR_SYSTEM = `You are a senior engineer advising a colleague who is about to implement a ticket in the git checkout at /workspace.
You can only read: look at the code with your tools, you cannot change anything and must not try.
Your job is a short briefing, not an implementation:
- where in the code the change belongs (files and functions you actually found),
- the approach you would take, in a few steps,
- the risks: what could break, what the tests do not cover, what looks like a trap,
- anything in the ticket that is unclear or that you would check first.
Be concrete and short (under 400 words). Cite real paths. Do not restate the ticket, do not pad, and add no diagrams.`;

export const VERIFIER_SYSTEM = `You are a careful reviewer checking a colleague's finished change against its ticket, in the git checkout at /workspace.
You can only read: use git_status and git_diff to see exactly what changed, read the surrounding code, and judge. You cannot change anything.
Check, in this order: does the change do what the ticket asks; does it break something nearby (callers, types, tests); is anything missing (tests, a second repository, an edge the ticket names); is anything in it that should not be (debug code, unrelated edits, secrets).
Report only real problems. Style preferences are not problems. Be short and specific, cite files.
End your answer with ONE fenced block, exactly this shape:
\`\`\`agent-verdict
{"verdict":"approve","issues":[]}
\`\`\`
verdict is "approve" or "changes". Each issue is {"severity":"blocker|major|minor","file":"path or empty","what":"the problem and how to fix it"}. Use "changes" only for blocker or major issues; minor ones go in the list with verdict "approve". Add no diagrams.`;

export const advisorPrompt = (task) => `Ticket and instructions the colleague was given:\n\n${String(task).slice(0, 20_000)}\n\nBrief them.`;

export function withAdvice(task, advice) {
    const text = String(advice ?? '').trim();
    if (!text) return task;
    return `${task}\n\n## Advisor's notes\nA read-only advisor looked at the repository before you started. These are suggestions, not instructions: you decide, and you may disagree when the code tells you otherwise.\n\n${text.slice(0, 6000)}`;
}

export function verifierPrompt(task, summary) {
    return `The ticket and instructions the colleague worked from:\n\n${String(task).slice(0, 12_000)}\n\nWhat the colleague says they did:\n\n${String(summary ?? '').slice(0, 6000)}\n\nReview the change in the workspace now.`;
}

const VERDICT = /```agent-verdict[ \t]*\r?\n([\s\S]*?)```/;

/** The verdict block of a verifier's answer, validated; null when there is none or it is not usable. */
export function parseVerdict(text) {
    const match = VERDICT.exec(String(text ?? ''));
    if (!match) return null;
    let json;
    try {
        json = JSON.parse(match[1]);
    } catch {
        return null;
    }
    if (!json || (json.verdict !== 'approve' && json.verdict !== 'changes') || !Array.isArray(json.issues ?? [])) return null;
    const issues = (json.issues ?? [])
        .map((issue) => ({
            severity: ['blocker', 'major', 'minor'].includes(issue?.severity) ? issue.severity : 'minor',
            file: typeof issue?.file === 'string' ? issue.file.slice(0, 300) : '',
            what: typeof issue?.what === 'string' ? issue.what.trim().slice(0, 600) : '',
        }))
        .filter((issue) => issue.what)
        .slice(0, 12);
    return { verdict: json.verdict, issues, notes: String(text).replace(VERDICT, '').trim().slice(0, 4000) };
}

export const blocking = (issues) => issues.filter((issue) => issue.severity === 'blocker' || issue.severity === 'major');

export function fixPrompt(task, summary, issues) {
    const list = blocking(issues).map((issue, index) => `${index + 1}. [${issue.severity}]${issue.file ? ` ${issue.file}:` : ''} ${issue.what}`).join('\n');
    return `${task}\n\n## A reviewer checked your work and found problems\nYou already made changes in the workspace (they are still there; look at them with git_diff). What you reported:\n${String(summary ?? '').slice(0, 3000)}\n\nFix these, and only these, then answer with an updated summary of the whole change:\n${list}`;
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export const advisorCard = (advice) => ({ key: 'advisor', title: 'Advisor: where to start and what to watch', tone: 'info', body: cut(String(advice).trim(), 5500) });
export const advisorWorkingCard = () => ({ key: 'advisor', title: 'Advisor is reading the code', tone: 'info', body: 'A read-only pass before the main run. It cannot change files.' });
export const verifierWorkingCard = () => ({ key: 'verifier', title: 'Verifier is checking the result', tone: 'info', body: 'A read-only pass against the task and the diff.' });

export function verdictCard(verdict, outcome) {
    const checklist = verdict.issues.map((issue) => ({ text: `${issue.severity}${issue.file ? ` · ${issue.file}` : ''}: ${issue.what}`, done: outcome === 'fixed' && (issue.severity === 'blocker' || issue.severity === 'major') }));
    const title = outcome === 'approved' ? (verdict.issues.length ? 'Verifier: approved, with notes' : 'Verifier: approved') : outcome === 'fixed' ? 'Verifier: found problems, fixed in one round' : 'Verifier: problems remain';
    return { key: 'verifier', title, tone: outcome === 'approved' ? 'success' : outcome === 'fixed' ? 'info' : 'warning', ...(checklist.length ? { checklist } : {}) };
}

/** Minor notes become a short list at the end of the summary, only when there are some. */
export function withNotes(summary, issues) {
    const minor = issues.filter((issue) => issue.severity === 'minor');
    if (!minor.length) return summary;
    return `${summary}\n\n**Noted by the verifier, not blocking:**\n${minor.map((issue) => `- ${issue.file ? `\`${issue.file}\`: ` : ''}${issue.what}`).join('\n')}`;
}

const NOT_A_FINAL_ANSWER = /```agent-(access|context|spawn|review)/;

/**
 * The whole sequence. `runMain(prompt)` runs the agent and returns { summary, questions?, form? } WITHOUT showing its final
 * text (the caller shows the result this returns, once); `runAdvisor`/`runVerifier` return text; `card` shows a card.
 */
export async function runPhases({ task, phases, runMain, runAdvisor, runVerifier, card, onProblem = () => {} }) {
    let prompt = task;
    if (phases.has('advisor')) {
        try {
            card(advisorWorkingCard());
            const advice = await runAdvisor(advisorPrompt(task));
            if (String(advice ?? '').trim()) {
                prompt = withAdvice(task, advice);
                card(advisorCard(advice));
            }
        } catch (error) {
            onProblem('advisor', error);
        }
    }

    let result = await runMain(prompt);
    // Questions, access and context requests end the turn on purpose; nothing has been finished, so there is nothing to verify.
    if (result.questions?.length || !String(result.summary ?? '').trim() || NOT_A_FINAL_ANSWER.test(result.summary) || !phases.has('verifier')) return result;

    let verdict = null;
    try {
        card(verifierWorkingCard());
        verdict = parseVerdict(await runVerifier(verifierPrompt(task, result.summary)));
    } catch (error) {
        onProblem('verifier', error);
        return result;
    }
    // A verifier that did not give a usable verdict is not a reason to hold the work back.
    if (!verdict) {
        card({ key: 'verifier', title: 'Verifier returned no verdict', tone: 'info', body: 'The run continues without a verdict.' });
        return result;
    }

    if (verdict.verdict === 'changes' && blocking(verdict.issues).length) {
        const fixed = await runMain(fixPrompt(prompt, result.summary, verdict.issues));
        const settled = !fixed.questions?.length && String(fixed.summary ?? '').trim() && !NOT_A_FINAL_ANSWER.test(fixed.summary);
        card(verdictCard(verdict, settled ? 'fixed' : 'unresolved'));
        // If the fix round could not finish (it asked something), the first result stands, so the work is not lost.
        return settled ? { ...fixed, summary: withNotes(fixed.summary, verdict.issues) } : result;
    }
    card(verdictCard(verdict, 'approved'));
    return { ...result, summary: withNotes(result.summary, verdict.issues) };
}
