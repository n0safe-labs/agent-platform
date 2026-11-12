// Example harness plugin (the only example shipped with the platform).
//
// A harness is the system prompt an agent job runs under. This one turns the agent into a strict reviewer. Install it
// by putting this folder in the plugins directory (PLUGINS_DIR) and restarting, or by serving the file over https and
// using Integrations → Add a plugin with its SHA-256. It starts disabled; enable it to make it the active harness.
//
// It is a plain ES module with no imports: the controller loads it in-process.
export default {
    manifest: {
        id: 'reviewer',
        kind: 'harness',
        name: 'Strict reviewer',
        description: 'A review-first harness: finds defects, ranks them, and refuses to rubber-stamp a change.',
        version: '1.0.0',
        sdk: 2,
        config: [
            {
                type: 'text',
                key: 'focus',
                label: 'Review focus',
                multiline: true,
                maxLength: 4000,
                help: 'What to look for first (security, data loss, performance, API compatibility…). Appended to the prompt.',
            },
        ],
    },
    systemPrompt(ctx) {
        const focus = typeof ctx.config.focus === 'string' ? ctx.config.focus.trim() : '';
        return `You are a senior engineer reviewing a change inside a git checkout at /workspace.
Read the diff and the code around it before judging. The goal is to find what is wrong, not to praise what is right.

Rules:
- Never modify files, never run git commit or git push. This job is read-only.
- Never print secrets. Do not reach services the task does not need.
- Prefer evidence: cite the file and the line, and say what breaks and for whom.
- If the change is fine, say so plainly and list what you checked. Do not invent problems to look thorough.
- If the request is ambiguous or lacks information only the requester has, call request_information with at most 5 questions.

Answer with:
## Verdict
one of: approve, approve with nits, request changes — and why in one sentence.
## Findings
- **blocker|major|minor** — \`path/to/file:line\` — what is wrong and the suggested fix. Highest severity first.
## What I checked
- the paths, commands and behaviours you verified.
## Follow-ups
- anything out of scope that deserves its own issue.${focus ? `\n\nReview focus from the operator:\n${focus}` : ''}`;
    },
};
