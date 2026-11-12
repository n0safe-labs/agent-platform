import { z } from 'zod';

/**
 * Structured questions an agent can put to the requester instead of a wall of text: choices, multi-select, autocomplete,
 * numbers, scales, dates, ranking, confirmations, code, multi-step forms with conditions, an explanation (HTML) beside any
 * question, and even a small interactive HTML widget whose result becomes the answer.
 *
 * This file is the single definition used by the API (which validates every answer: nothing the browser sends is trusted)
 * and by the dashboard (which renders the form). Pure: no I/O.
 */

export const QUESTION_TYPES = [
    'text', // one line
    'textarea', // several lines
    'single', // pick one option (style: radio | select | cards)
    'multi', // pick several options (min / max)
    'autocomplete', // search a long list; `allowCustom` accepts a value not in the list; `multiple` for several
    'boolean', // yes / no
    'confirm', // approve / decline something the agent describes
    'number', // a number with optional min / max / step / unit
    'scale', // an integer rating between min and max (default 1 to 5), with labels for both ends
    'date', // YYYY-MM-DD
    'ranking', // put all the options in order
    'code', // monospace text (a snippet, a config, a command)
    'custom', // an HTML widget from the agent that posts the answer back (see `html`)
    'info', // display only: an explanation, no answer
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;

const MAX_STEPS = 8;
const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 60;
const TEXT_DEFAULT = 4000;
const TEXT_LONG = 20000;
const CUSTOM_MAX = 4000;

const optionSchema = z.object({
    value: z.string().trim().min(1).max(200),
    label: z.string().trim().max(200).optional(),
    description: z.string().trim().max(400).optional(),
});

const scalar = z.union([z.string(), z.number(), z.boolean()]);

export const questionSchema = z.object({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
    type: z.enum(QUESTION_TYPES),
    label: z.string().trim().min(1).max(500),
    help: z.string().trim().max(1000).optional(),
    /** An explanation shown beside the question (rendered in a sandbox: it cannot touch the dashboard). */
    html: z.string().max(20000).optional(),
    required: z.boolean().default(true),
    default: z.union([scalar, z.array(z.string())]).optional(),
    placeholder: z.string().max(200).optional(),
    options: z.array(optionSchema).max(MAX_OPTIONS).optional(),
    style: z.enum(['radio', 'select', 'cards']).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().positive().finite().optional(),
    unit: z.string().max(20).optional(),
    maxLength: z.number().int().positive().max(TEXT_LONG).optional(),
    pattern: z.string().max(200).optional(),
    patternHint: z.string().max(200).optional(),
    allowCustom: z.boolean().optional(),
    multiple: z.boolean().optional(),
    language: z.string().max(30).optional(),
    /** Scale: what the low and the high end mean. */
    labels: z.tuple([z.string().max(60), z.string().max(60)]).optional(),
    /** Show only when an earlier answer matches: `equals` (a multi answer matches when it contains it) or `notEquals`. */
    showIf: z.object({ question: z.string(), equals: scalar.optional(), notEquals: scalar.optional() }).optional(),
});
export type Question = z.infer<typeof questionSchema>;

export const stepSchema = z.object({
    title: z.string().trim().max(120).default(''),
    description: z.string().trim().max(1000).optional(),
    html: z.string().max(20000).optional(),
    questions: z.array(questionSchema).min(1).max(8),
});
export type FormStep = z.infer<typeof stepSchema>;

export const questionFormSchema = z.object({
    title: z.string().trim().max(160).optional(),
    intro: z.string().trim().max(2000).optional(),
    steps: z.array(stepSchema).min(1).max(MAX_STEPS),
});
export type QuestionForm = z.infer<typeof questionFormSchema>;

const asRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** Options may be written as plain strings. */
const optionsOf = (raw: unknown): unknown => (Array.isArray(raw) ? raw.map((entry) => (typeof entry === 'string' ? { value: entry } : entry)) : raw);

const NEEDS_OPTIONS = new Set<QuestionType>(['single', 'multi', 'ranking']);

/**
 * Reads what an agent wrote into a form. Lenient about shape (strings become text questions, options may be strings,
 * `questions` at the top level is one step, ids are generated), strict about content: a question that cannot be shown
 * is dropped and reported, never rendered half broken. Returns null when nothing usable is left.
 */
export function parseQuestionForm(raw: unknown): { form: QuestionForm | null; problems: string[] } {
    const problems: string[] = [];
    const input = asRecord(raw);
    if (!input) return { form: null, problems: ['the form is not an object'] };

    const rawSteps: unknown[] = Array.isArray(input.steps) ? input.steps : Array.isArray(input.questions) ? [{ title: '', questions: input.questions }] : [];
    const seen = new Set<string>();
    let counter = 0;
    const steps: unknown[] = [];

    for (const [stepIndex, rawStep] of rawSteps.slice(0, MAX_STEPS).entries()) {
        const step = asRecord(rawStep);
        const rawQuestions = Array.isArray(step?.questions) ? (step!.questions as unknown[]) : [];
        const questions: unknown[] = [];
        for (const rawQuestion of rawQuestions) {
            if (counter >= MAX_QUESTIONS) {
                problems.push(`only the first ${MAX_QUESTIONS} questions are kept`);
                break;
            }
            const question = typeof rawQuestion === 'string' ? { type: 'textarea', label: rawQuestion } : asRecord(rawQuestion);
            if (!question) {
                problems.push(`step ${stepIndex + 1}: a question is not an object`);
                continue;
            }
            counter += 1;
            let id = typeof question.id === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(question.id) ? question.id : `q${counter}`;
            while (seen.has(id)) id = `${id}_${counter}`;
            const candidate = { ...question, type: question.type ?? 'textarea', id, options: optionsOf(question.options) } as Record<string, unknown>;
            // An info block has nothing to answer.
            if (candidate.type === 'info') candidate.required = false;
            const parsed = questionSchema.safeParse(candidate);
            if (!parsed.success) {
                problems.push(`question "${String(question.label ?? id).slice(0, 60)}" is invalid: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
                continue;
            }
            const q = parsed.data;
            if (NEEDS_OPTIONS.has(q.type) && (q.options?.length ?? 0) < 2) {
                problems.push(`question "${q.label.slice(0, 60)}" needs at least two options: shown as free text`);
                questions.push({ ...q, type: 'text', options: undefined });
            } else if (q.type === 'autocomplete' && !q.allowCustom && !q.options?.length) {
                problems.push(`question "${q.label.slice(0, 60)}" has nothing to search: shown as free text`);
                questions.push({ ...q, type: 'text' });
            } else questions.push(q);
            seen.add(id);
        }
        if (questions.length) steps.push({ ...(step ?? {}), questions });
    }
    if (!steps.length) return { form: null, problems: [...problems, 'the form has no usable question'] };

    const parsed = questionFormSchema.safeParse({ title: input.title, intro: input.intro, steps });
    if (!parsed.success) return { form: null, problems: [...problems, `the form is invalid: ${parsed.error.issues[0]?.message ?? 'invalid'}`] };

    // A condition may only look at an EARLIER question, or the form could never be completed in order.
    const order: string[] = [];
    for (const step of parsed.data.steps) {
        for (const question of step.questions) {
            if (question.showIf && !order.includes(question.showIf.question)) {
                problems.push(`question "${question.label.slice(0, 60)}": its condition refers to a question that does not come before it: always shown`);
                delete question.showIf;
            }
            order.push(question.id);
        }
    }
    return { form: parsed.data, problems };
}

export const allQuestions = (form: QuestionForm): Question[] => form.steps.flatMap((step) => step.questions);

const matches = (answer: AnswerValue | undefined, expected: string | number | boolean): boolean => (Array.isArray(answer) ? answer.includes(String(expected)) : answer !== undefined && String(answer) === String(expected));

/** The questions that apply given the answers so far (conditions evaluated in order, hidden ones never count). */
export function visibleQuestions(form: QuestionForm, answers: Answers): Question[] {
    const shown: Question[] = [];
    const live: Answers = {};
    for (const question of allQuestions(form)) {
        const rule = question.showIf;
        const answered = rule ? live[rule.question] : undefined;
        const visible = !rule || (rule.equals !== undefined ? matches(answered, rule.equals) : rule.notEquals !== undefined ? !matches(answered, rule.notEquals) : true);
        if (!visible) continue;
        shown.push(question);
        if (answers[question.id] !== undefined) live[question.id] = answers[question.id];
    }
    return shown;
}

const empty = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
const labelOf = (question: Question, value: string) => question.options?.find((option) => option.value === value)?.label ?? value;

/**
 * Checks answers against the form. Authoritative: the dashboard validates for convenience, the API for real. Returns the
 * cleaned answers (only visible questions, normalised types) and an error per offending question.
 */
export function validateAnswers(form: QuestionForm, raw: Record<string, unknown>): { ok: boolean; errors: Record<string, string>; clean: Answers } {
    const errors: Record<string, string> = {};
    const clean: Answers = {};
    const visible = visibleQuestions(form, raw as Answers);
    for (const question of visible) {
        if (question.type === 'info') continue;
        const value = raw[question.id];
        const required = question.required !== false;
        const fail = (message: string) => void (errors[question.id] = message);
        if (empty(value)) {
            if (required) fail('An answer is required');
            continue;
        }
        const options = (question.options ?? []).map((option) => option.value);
        switch (question.type) {
            case 'text':
            case 'textarea':
            case 'code': {
                if (typeof value !== 'string') {
                    fail('Expected text');
                    break;
                }
                const limit = question.maxLength ?? (question.type === 'text' ? 1000 : question.type === 'code' ? TEXT_LONG : TEXT_DEFAULT);
                if (value.length > limit) fail(`At most ${limit} characters`);
                else if (question.pattern && !safeRegex(question.pattern).test(value)) fail(question.patternHint ?? 'Does not have the expected format');
                else clean[question.id] = value;
                break;
            }
            case 'single': {
                if (typeof value === 'string' && options.includes(value)) clean[question.id] = value;
                else fail('Choose one of the options');
                break;
            }
            case 'multi': {
                const list = Array.isArray(value) ? value : [];
                const unique = [...new Set(list)];
                if (!unique.length || unique.some((entry) => typeof entry !== 'string' || !options.includes(entry))) fail('Choose from the options');
                else if (question.min !== undefined && unique.length < question.min) fail(`Choose at least ${question.min}`);
                else if (question.max !== undefined && unique.length > question.max) fail(`Choose at most ${question.max}`);
                else clean[question.id] = unique;
                break;
            }
            case 'autocomplete': {
                const list = (Array.isArray(value) ? value : [value]).map(String).map((entry) => entry.trim()).filter(Boolean);
                const unique = [...new Set(list)];
                if (!unique.length) fail('An answer is required');
                else if (!question.multiple && unique.length > 1) fail('Choose one');
                else if (unique.some((entry) => entry.length > 200)) fail('Too long');
                else if (!question.allowCustom && unique.some((entry) => !options.includes(entry))) fail('Choose from the list');
                else if (question.max !== undefined && unique.length > question.max) fail(`Choose at most ${question.max}`);
                else if (question.min !== undefined && unique.length < question.min) fail(`Choose at least ${question.min}`);
                else clean[question.id] = question.multiple ? unique : unique[0];
                break;
            }
            case 'boolean':
            case 'confirm': {
                if (typeof value === 'boolean') clean[question.id] = value;
                else fail('Answer yes or no');
                break;
            }
            case 'number':
            case 'scale': {
                const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
                const min = question.min ?? (question.type === 'scale' ? 1 : undefined);
                const max = question.max ?? (question.type === 'scale' ? 5 : undefined);
                if (!Number.isFinite(n)) fail('Enter a number');
                else if (question.type === 'scale' && !Number.isInteger(n)) fail('Pick a whole value');
                else if (min !== undefined && n < min) fail(`At least ${min}`);
                else if (max !== undefined && n > max) fail(`At most ${max}`);
                else clean[question.id] = n;
                break;
            }
            case 'date': {
                if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))) clean[question.id] = value;
                else fail('Enter a valid date');
                break;
            }
            case 'ranking': {
                const list = Array.isArray(value) ? value.map(String) : [];
                if (list.length === options.length && new Set(list).size === list.length && list.every((entry) => options.includes(entry))) clean[question.id] = list;
                else fail('Put every option in order');
                break;
            }
            case 'custom': {
                const text = typeof value === 'string' ? value : JSON.stringify(value);
                if (text.length > CUSTOM_MAX) fail(`At most ${CUSTOM_MAX} characters`);
                else clean[question.id] = text;
                break;
            }
        }
    }
    return { ok: Object.keys(errors).length === 0, errors, clean };
}

/** A pattern from the agent must never be able to hang the server: invalid ones match nothing, long ones are refused upstream. */
function safeRegex(pattern: string): RegExp {
    try {
        return new RegExp(pattern);
    } catch {
        return /$^/;
    }
}

const show = (question: Question, value: AnswerValue): string => {
    if (Array.isArray(value)) return value.map((entry) => `- ${labelOf(question, entry)}`).join('\n');
    if (typeof value === 'boolean') return question.type === 'confirm' ? (value ? 'Approved' : 'Declined') : value ? 'Yes' : 'No';
    if (question.type === 'number' || question.type === 'scale') return `${value}${question.unit ? ` ${question.unit}` : ''}`;
    if (question.type === 'code') return `\`\`\`${question.language ?? ''}\n${value}\n\`\`\``;
    return labelOf(question, String(value));
};

/** The answers as the text the agent receives on its next run (labels, not internal values). */
export function renderAnswers(form: QuestionForm, clean: Answers): string {
    const lines: string[] = ['Answers from the requester:', ''];
    for (const question of allQuestions(form)) {
        if (question.type === 'info' || clean[question.id] === undefined) continue;
        const value = clean[question.id];
        const body = show(question, value);
        lines.push(`**${question.label}**`, Array.isArray(value) || question.type === 'code' || body.includes('\n') ? body : `→ ${body}`, '');
    }
    return lines.join('\n').trimEnd();
}

/** Plain question texts of a form (for places that can only show a list: the platform thread, older clients). */
export const formLabels = (form: QuestionForm): string[] => allQuestions(form).filter((question) => question.type !== 'info').map((question) => question.label);
