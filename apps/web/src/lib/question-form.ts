import { allQuestions, renderAnswers, validateAnswers, visibleQuestions, type AnswerValue, type Answers, type Question, type QuestionForm } from '@agent-platform/api-contracts';

export const isEmpty = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

/** Defaults only; a ranking is never pre-answered (the person has to look at the order). */
export function initialAnswers(form: QuestionForm): Answers {
    const answers: Answers = {};
    for (const question of allQuestions(form)) {
        if (question.default === undefined || question.type === 'info' || question.type === 'ranking') continue;
        answers[question.id] = question.default as AnswerValue;
    }
    return answers;
}

/** The questions of one step that apply given the answers (conditions may hide any of them). */
export function stepQuestions(form: QuestionForm, stepIndex: number, answers: Answers): Question[] {
    const ids = new Set(form.steps[stepIndex]?.questions.map((question) => question.id));
    return visibleQuestions(form, answers).filter((question) => ids.has(question.id));
}

/** Errors of the visible questions of ONE step (later steps are ignored). */
export function stepErrors(form: QuestionForm, stepIndex: number, answers: Answers): Record<string, string> {
    const ids = new Set(stepQuestions(form, stepIndex, answers).map((question) => question.id));
    return Object.fromEntries(Object.entries(validateAnswers(form, answers).errors).filter(([id]) => ids.has(id)));
}

export const stepIsValid = (form: QuestionForm, stepIndex: number, answers: Answers) => Object.keys(stepErrors(form, stepIndex, answers)).length === 0;

/** Steps that still have something to show or ask. A step whose questions are all hidden is skipped. */
export const activeSteps = (form: QuestionForm, answers: Answers): number[] => form.steps.flatMap((_, index) => (stepQuestions(form, index, answers).length ? [index] : []));

export type ReviewLine = { id: string; step: number; label: string; text: string };

/** What the person is about to send, per visible answered question (text as the agent will read it). */
export function reviewLines(form: QuestionForm, answers: Answers): { lines: ReviewLine[]; text: string; ok: boolean; errors: Record<string, string> } {
    const { ok, errors, clean } = validateAnswers(form, answers);
    const lines: ReviewLine[] = [];
    form.steps.forEach((step, index) => {
        for (const question of stepQuestions(form, index, answers)) {
            if (question.type === 'info' || clean[question.id] === undefined) continue;
            const one = renderAnswers({ steps: [{ title: '', questions: [question] }] }, clean).split('\n').slice(3).join('\n').replace(/^→ /, '');
            lines.push({ id: question.id, step: index, label: question.label, text: one });
        }
    });
    return { lines, text: renderAnswers(form, clean), ok, errors };
}

/** Small stable hash (djb2): a changed form must not reuse an old draft. */
export function hashForm(form: QuestionForm): string {
    const text = JSON.stringify(form);
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
    return hash.toString(36);
}

export const draftKey = (jobId: string, form: QuestionForm) => `agent-question-draft:${jobId}:${hashForm(form)}`;

export function loadDraft(key: string): Answers | null {
    try {
        const raw = window.localStorage.getItem(key);
        const parsed: unknown = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Answers) : null;
    } catch {
        return null;
    }
}

export function saveDraft(key: string, answers: Answers | null) {
    try {
        if (answers && Object.keys(answers).length) window.localStorage.setItem(key, JSON.stringify(answers));
        else window.localStorage.removeItem(key);
    } catch {
        /* storage unavailable: the form still works */
    }
}
