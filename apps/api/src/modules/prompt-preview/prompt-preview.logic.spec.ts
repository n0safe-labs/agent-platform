import { describe, expect, it } from 'vitest';
import {
    applySectionToggles,
    DEFAULT_PROMPT_SECTIONS,
    disabledSections,
    estimateTokens,
    normalizeToggles,
    omittedNote,
    promptWarnings,
    selectWithinBudget,
    splitPromptSections,
    TOTAL_TOKEN_WARN,
} from './prompt-preview.logic';

describe('estimateTokens', () => {
    it('is ~4 characters per token and zero for nothing', () => {
        expect(estimateTokens('')).toBe(0);
        expect(estimateTokens(null)).toBe(0);
        expect(estimateTokens('12345678')).toBe(2);
        expect(estimateTokens('a'.repeat(401))).toBe(101);
    });
});

describe('splitPromptSections', () => {
    it('keeps the preamble and splits on top-level headings', () => {
        const sections = splitPromptSections('You are an agent.\n\n## Task\n\nDo it.\n\n## Validation\n\nRun it.');
        expect(sections.map((section) => section.label)).toEqual(['Preamble', 'Task', 'Validation']);
        expect(sections[0].id).toBe('preamble');
        expect(sections[1].text).toBe('Do it.');
        expect(sections[2].tokens).toBe(estimateTokens('Run it.'));
    });

    it('never splits inside a fenced block (a diff can contain headings)', () => {
        const prompt = '## The change\n\n```diff\n## not a heading\n+line\n```\n\n## Task\n\nReview.';
        const sections = splitPromptSections(prompt);
        expect(sections.map((section) => section.label)).toEqual(['Preamble', 'The change', 'Task']);
        expect(sections[1].text).toContain('## not a heading');
    });

    it('makes duplicate labels unique', () => {
        expect(splitPromptSections('## Review\nA\n## Review\nB').map((section) => section.id)).toEqual(['preamble', 'review', 'review-2']);
    });
});

describe('toggles', () => {
    it('defaults every section on and lets partial stored values override one', () => {
        expect(normalizeToggles(undefined)).toEqual(DEFAULT_PROMPT_SECTIONS);
        expect(normalizeToggles({ memory: false, knowledge: 'yes' })).toEqual({ ...DEFAULT_PROMPT_SECTIONS, memory: false });
        expect(disabledSections({ ...DEFAULT_PROMPT_SECTIONS, knowledge: false, extensions: false })).toEqual(['knowledge', 'extensions']);
    });

    it('removes the context a switched-off section supplied and names it', () => {
        const { context, disabled } = applySectionToggles(
            { repositoryFullName: 'acme/app', issueNumber: 1, shared: '## Shared context', platformTools: true, testing: { environments: 'envs' }, extensions: [{ extension: 'x', text: 'y' }] },
            { memory: false, knowledge: false, environments: false, extensions: false },
        );
        expect(context.shared).toBeUndefined();
        expect(context.platformTools).toBe(false);
        expect(context.testing).toBeNull();
        expect(context.extensions).toEqual([]);
        expect(disabled).toEqual(['What earlier runs learned', 'Knowledge and extra tools', 'Test environments', 'Installed extensions']);
        expect(context.disabledSections).toEqual(disabled);
    });
});

describe('selectWithinBudget', () => {
    it('keeps the best-ranked items that fit and reports the rest', () => {
        const items = [1, 2, 3, 4].map((id) => ({ id, tokens: 100 }));
        const { kept, omitted } = selectWithinBudget(items, { budgetTokens: 250, tokensOf: (item) => item.tokens });
        expect(kept.map((item) => item.id)).toEqual([1, 2]);
        expect(omitted.map((item) => item.id)).toEqual([3, 4]);
        expect(omittedNote(2, 'memory')).toBe('_2 more memories were omitted to keep this within its token budget._');
        expect(omittedNote(1, 'memory')).toContain('1 more memory was omitted');
    });
});

describe('promptWarnings', () => {
    it('warns about one oversized section and an oversized prompt', () => {
        const sections = [
            { id: 'a', label: 'Task', included: true, reason: null, chars: 10, tokens: 10, text: '' },
            { id: 'b', label: 'Big', included: true, reason: null, chars: 10, tokens: 4000, text: '' },
            { id: 'off', label: 'Off', included: false, reason: 'off', chars: 0, tokens: 9000, text: '' },
        ];
        const warnings = promptWarnings(sections, TOTAL_TOKEN_WARN + 1);
        expect(warnings).toHaveLength(2);
        expect(warnings[0].section).toBe('Big');
        expect(warnings[1].section).toBe('prompt');
        expect(promptWarnings(sections, 100)).toHaveLength(1);
    });
});
