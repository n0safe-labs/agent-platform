// Escalation instead of guessing: the agent may stop its turn and ask one concise question when the answer only a person
// has decides the work. The platform already has an answer flow (the question channel parks the job and resumes it with
// the answer), so the escalation rides it: one question, a `needs-help` card with what the agent would assume, and a
// `needs_help` payload for hosts that forward it as its own event.
export const NEEDS_HELP_KEY = 'needs-help';
export const NEEDS_HELP_EVENT = 'agent.needs_help';
export const MAX_QUESTION_CHARS = 300;
const MAX_CONTEXT_CHARS = 600;
const MAX_ASSUME_CHARS = 200;

/** Offered by the loop when nobody is autonomous and the host can carry questions. */
export const REQUEST_HELP = {
    type: 'function',
    function: {
        name: 'request_help',
        description:
            'Stop and ask a person one question when the answer decides the work and only they have it (which environment, which of two designs, whether a change is wanted at all). ' +
            'Use it instead of guessing when a wrong guess would waste the run; otherwise decide with the least risky assumption. ' +
            'It ends your turn: the job waits for the answer and runs again with it. Ask ONE concise question, say what you would assume if nobody answers, and do not use it for something you can find in the repository.',
        parameters: {
            type: 'object',
            properties: {
                question: { type: 'string', maxLength: MAX_QUESTION_CHARS, description: 'One concise question, at most 300 characters.' },
                context: { type: 'string', maxLength: MAX_CONTEXT_CHARS, description: 'One or two sentences: what you checked and what you cannot decide alone.' },
                assume: { type: 'string', maxLength: MAX_ASSUME_CHARS, description: 'The least risky assumption you would proceed with if nobody answers.' },
            },
            required: ['question'],
            additionalProperties: false,
        },
    },
};

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** Validates the call. A wall of text or an empty question is refused with an instruction the model can follow. */
export function parseHelp(raw) {
    const value = raw && typeof raw === 'object' ? raw : {};
    const question = typeof value.question === 'string' ? value.question.trim() : '';
    if (!question) return { error: 'give the one question you need answered' };
    if (question.length > MAX_QUESTION_CHARS) return { error: `keep the question under ${MAX_QUESTION_CHARS} characters; detail belongs in context` };
    const help = { question };
    const context = text(value.context, MAX_CONTEXT_CHARS);
    const assume = text(value.assume, MAX_ASSUME_CHARS);
    if (context) help.context = context;
    if (assume) help.assume = assume;
    return { help };
}

/** The card people see: the question, why it is blocking, and what the agent would do without an answer. */
export function helpCard(help, { step = null } = {}) {
    const rows = [
        `**${help.question}**`,
        '',
        help.context ? help.context : 'The agent cannot decide this from the repository alone.',
        help.assume ? `\nIf nobody answers, it would assume: ${help.assume}` : '',
    ].filter(Boolean);
    return {
        key: NEEDS_HELP_KEY,
        title: 'The agent needs help',
        tone: 'warning',
        body: [...rows, '', '```agent-needs-help', JSON.stringify({ question: help.question, ...(help.context ? { context: help.context } : {}), ...(help.assume ? { assume: help.assume } : {}), ...(step ? { step } : {}) }), '```'].join('\n'),
        ...(step ? { facts: [{ label: 'Paused at step', value: String(step) }] } : {}),
    };
}

/** The payload for a host that forwards escalation as its own event (`agent.needs_help`). */
export function helpPayload(help, { step = null } = {}) {
    return { type: NEEDS_HELP_EVENT, kind: 'needs_help', question: help.question, ...(help.context ? { context: help.context } : {}), ...(help.assume ? { assume: help.assume } : {}), ...(step ? { step } : {}) };
}

/**
 * The turn-ending result: the platform's answer flow shows the question, parks the job and resumes it with the answer.
 * `pending` tells a host that the run stopped on purpose.
 */
export function helpResult(help, { step = null } = {}) {
    return {
        summary: '',
        questions: [help.question],
        needsHelp: { question: help.question, ...(help.context ? { context: help.context } : {}), ...(help.assume ? { assume: help.assume } : {}), ...(step ? { step } : {}) },
    };
}

/** One escalation per run by default: a second one is refused so the run cannot stall waiting twice. */
export function readHelpLimit(env = process.env) {
    const parsed = Number.parseInt(env.AGENT_HELP_LIMIT ?? '', 10);
    return Number.isFinite(parsed) ? Math.min(3, Math.max(0, parsed)) : 1;
}
