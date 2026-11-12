import { describe, expect, it } from 'vitest';
import { parseQuestionForm } from '@agent-platform/api-contracts';
import { activeSteps, draftKey, hashForm, initialAnswers, reviewLines, stepIsValid, stepQuestions } from './question-form';

const form = parseQuestionForm({
    steps: [
        { title: 'One', questions: [{ id: 'db', type: 'single', label: 'DB', options: ['pg', 'sqlite'], default: 'pg' }, { id: 'n', type: 'number', label: 'N', unit: 'ms' }] },
        { title: 'Two', questions: [{ id: 'url', type: 'text', label: 'URL', showIf: { question: 'db', equals: 'pg' } }, { id: 'ok', type: 'confirm', label: 'Go?' }] },
        { title: 'Three', questions: [{ id: 'why', type: 'text', label: 'Why', showIf: { question: 'db', equals: 'mysql' } }] },
    ],
}).form!;

describe('question-form', () => {
    it('starts from defaults', () => expect(initialAnswers(form)).toEqual({ db: 'pg' }));

    it('validates one step at a time and follows conditions', () => {
        expect(stepIsValid(form, 0, { db: 'pg' })).toBe(false);
        expect(stepIsValid(form, 0, { db: 'pg', n: 5 })).toBe(true);
        expect(stepQuestions(form, 1, { db: 'pg' }).map((q) => q.id)).toEqual(['url', 'ok']);
        expect(stepQuestions(form, 1, { db: 'sqlite' }).map((q) => q.id)).toEqual(['ok']);
        expect(activeSteps(form, { db: 'pg' })).toEqual([0, 1]);
    });

    it('builds review lines from visible answers only', () => {
        const review = reviewLines(form, { db: 'sqlite', n: 5, url: 'stale', ok: false });
        expect(review.ok).toBe(true);
        expect(review.lines.map((line) => [line.id, line.text])).toEqual([['db', 'sqlite'], ['n', '5 ms'], ['ok', 'Declined']]);
        expect(review.text).toContain('**DB**');
    });

    it('keys drafts by job and form', () => {
        expect(draftKey('j1', form)).toBe(`agent-question-draft:j1:${hashForm(form)}`);
        expect(hashForm(form)).not.toBe(hashForm({ ...form, title: 'x' }));
    });
});
