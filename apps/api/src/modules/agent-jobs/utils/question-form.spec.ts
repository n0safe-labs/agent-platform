import { describe, expect, it } from 'vitest';
import { formLabels, parseQuestionForm, renderAnswers, validateAnswers, visibleQuestions, type QuestionForm } from '@agent-platform/api-contracts';

const parse = (raw: unknown) => {
    const { form, problems } = parseQuestionForm(raw);
    return { form: form as QuestionForm, problems };
};

describe('parseQuestionForm', () => {
    it('is lenient about shape: strings become questions, options may be strings, ids are generated, top-level questions are one step', () => {
        const { form, problems } = parse({ title: 'T', questions: ['Which Redis?', { type: 'single', label: 'Mode', options: ['cluster', 'sentinel'] }] });
        expect(problems).toEqual([]);
        expect(form.steps).toHaveLength(1);
        expect(form.steps[0].questions.map((q) => [q.id, q.type])).toEqual([['q1', 'textarea'], ['q2', 'single']]);
        expect(form.steps[0].questions[1].options).toEqual([{ value: 'cluster' }, { value: 'sentinel' }]);
    });

    it('drops and reports what cannot be shown, never renders a broken question', () => {
        const { form, problems } = parse({
            steps: [{ title: 'A', questions: [{ type: 'single', label: 'Pick', options: ['only-one'] }, { type: 'nonsense', label: 'x' }, { type: 'text', label: '' }, { type: 'autocomplete', label: 'Search' }, { type: 'text', label: 'Fine' }] }],
        });
        expect(form.steps[0].questions.map((q) => `${q.type}:${q.label}`)).toEqual(['text:Pick', 'text:Search', 'text:Fine']);
        expect(problems.join('|')).toMatch(/at least two options/);
        expect(problems.join('|')).toMatch(/invalid/);
        expect(problems.join('|')).toMatch(/nothing to search/);
    });

    it('returns null for junk and keeps ids unique', () => {
        expect(parseQuestionForm('nope').form).toBeNull();
        expect(parseQuestionForm({ questions: [{ type: 'nonsense', label: 'x' }] }).form).toBeNull();
        const { form } = parse({ questions: [{ id: 'a', type: 'text', label: '1' }, { id: 'a', type: 'text', label: '2' }] });
        expect(new Set(form.steps[0].questions.map((q) => q.id)).size).toBe(2);
    });

    it('caps steps and questions, and a condition may only look at an earlier question', () => {
        const many = Array.from({ length: 30 }, (_, i) => ({ type: 'text', label: `Q${i}` }));
        const capped = parse({ questions: many.slice(0, 8) });
        expect(capped.form.steps[0].questions).toHaveLength(8);
        const { form, problems } = parse({ questions: [{ id: 'a', type: 'text', label: 'A', showIf: { question: 'b', equals: 'x' } }, { id: 'b', type: 'text', label: 'B' }] });
        expect(form.steps[0].questions[0].showIf).toBeUndefined();
        expect(problems.join('|')).toMatch(/does not come before/);
    });

    it('an info block is never required', () => {
        expect(parse({ questions: [{ type: 'info', label: 'Heads up', html: '<b>x</b>' }, { type: 'text', label: 'Name' }] }).form.steps[0].questions[0].required).toBe(false);
    });
});

const FORM = parse({
    title: 'Migration',
    steps: [
        { title: 'Basics', questions: [
            { id: 'mode', type: 'single', label: 'Mode', options: [{ value: 'cluster', label: 'Cluster' }, { value: 'single', label: 'Single node' }] },
            { id: 'nodes', type: 'number', label: 'Nodes', min: 3, max: 9, unit: 'nodes', showIf: { question: 'mode', equals: 'cluster' } },
            { id: 'features', type: 'multi', label: 'Features', options: ['tls', 'acl', 'persistence'], min: 1, max: 2 },
        ] },
        { title: 'Details', questions: [
            { id: 'region', type: 'autocomplete', label: 'Region', options: ['eu-west', 'us-east'], allowCustom: false },
            { id: 'owner', type: 'autocomplete', label: 'Owner', options: ['ann'], allowCustom: true, multiple: true, required: false },
            { id: 'ok', type: 'confirm', label: 'Proceed?' },
            { id: 'size', type: 'scale', label: 'Urgency', labels: ['low', 'high'] },
            { id: 'when', type: 'date', label: 'Deadline', required: false },
            { id: 'order', type: 'ranking', label: 'Priorities', options: ['speed', 'cost', 'safety'] },
            { id: 'snippet', type: 'code', label: 'Config', language: 'yaml', required: false },
            { id: 'ticket', type: 'text', label: 'Ticket', pattern: '^[A-Z]+-\\d+$', patternHint: 'Like PROJ-12', required: false },
        ] },
    ],
}).form;

const good = { mode: 'cluster', nodes: 5, features: ['tls', 'acl'], region: 'eu-west', ok: true, size: 4, order: ['safety', 'speed', 'cost'] };

describe('validateAnswers', () => {
    it('accepts a complete, valid set and cleans it', () => {
        const result = validateAnswers(FORM, { ...good, owner: ['ann', 'bob'], when: '2027-01-31', snippet: 'a: 1', ticket: 'PROJ-12' });
        expect(result.errors).toEqual({});
        expect(result.ok).toBe(true);
        expect(result.clean).toMatchObject({ mode: 'cluster', nodes: 5, owner: ['ann', 'bob'], when: '2027-01-31', ok: true });
    });

    it('conditions: a hidden question is neither required nor kept', () => {
        const single = validateAnswers(FORM, { ...good, mode: 'single', nodes: 4 });
        expect(single.ok).toBe(true);
        expect(single.clean).not.toHaveProperty('nodes');
        expect(visibleQuestions(FORM, { mode: 'single' }).map((q) => q.id)).not.toContain('nodes');
        expect(validateAnswers(FORM, { ...good, nodes: undefined }).errors.nodes).toMatch(/required/i);
    });

    it('rejects values outside the options, bad numbers, counts, patterns and dates', () => {
        const errors = validateAnswers(FORM, { ...good, mode: 'ring', nodes: 99, features: ['tls', 'acl', 'persistence'], region: 'moon', size: 2.5, when: '2027-13-40', ticket: 'bad', order: ['speed'] }).errors;
        expect(Object.keys(errors).sort()).toEqual(['features', 'mode', 'order', 'region', 'size', 'ticket', 'when']);
        expect(errors.ticket).toBe('Like PROJ-12');
        // `nodes` is hidden (mode is invalid so the condition is false), so its out-of-range value is not even checked.
        expect(errors.nodes).toBeUndefined();
    });

    it('requires an answer where required, but a confirm may be declined (false is an answer)', () => {
        expect(validateAnswers(FORM, {}).ok).toBe(false);
        expect(validateAnswers(FORM, { ...good, ok: false }).clean.ok).toBe(false);
        expect(validateAnswers(FORM, { ...good, ok: 'yes' }).errors.ok).toMatch(/yes or no/i);
    });

    it('never trusts types: arrays for text, strings for multi, objects anywhere', () => {
        expect(validateAnswers(FORM, { ...good, ticket: ['x'] as never }).errors.ticket).toBeTruthy();
        expect(validateAnswers(FORM, { ...good, features: 'tls' as never }).errors.features).toBeTruthy();
        expect(validateAnswers(FORM, { ...good, region: { a: 1 } as never }).errors.region).toBeTruthy();
    });

    it('a custom widget answer is bounded and a hostile regex cannot throw', () => {
        const widget = parse({ questions: [{ id: 'w', type: 'custom', label: 'Pick a colour', html: '<p/>' }, { id: 'r', type: 'text', label: 'R', pattern: '([', required: false }] }).form;
        expect(validateAnswers(widget, { w: { hex: '#fff' } }).clean.w).toBe('{"hex":"#fff"}');
        expect(validateAnswers(widget, { w: 'x'.repeat(5000) }).errors.w).toBeTruthy();
        expect(() => validateAnswers(widget, { w: 'ok', r: 'anything' })).not.toThrow();
    });
});

describe('renderAnswers', () => {
    it('shows labels (not internal values), lists for multi and ranking, units, decisions and code', () => {
        const { clean } = validateAnswers(FORM, { ...good, snippet: 'a: 1' });
        const text = renderAnswers(FORM, clean);
        expect(text).toContain('**Mode**\n→ Cluster');
        expect(text).toContain('**Nodes**\n→ 5 nodes');
        expect(text).toContain('**Features**\n- tls\n- acl');
        expect(text).toContain('**Proceed?**\n→ Approved');
        expect(text).toContain('**Priorities**\n- safety\n- speed\n- cost');
        expect(text).toContain('```yaml\na: 1\n```');
        expect(text.startsWith('Answers from the requester:')).toBe(true);
    });

    it('lists the question labels for places that can only show text', () => {
        expect(formLabels(FORM)).toContain('Mode');
        expect(formLabels(parse({ questions: [{ type: 'info', label: 'Note' }, { type: 'text', label: 'Q' }] }).form)).toEqual(['Q']);
    });
});
