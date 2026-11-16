import { describe, expect, it } from 'vitest';
import { diffPreviews, type PreviewLike } from './context-diff';

const preview = (over: Partial<PreviewLike> = {}): PreviewLike => ({
    prompt: 'a\nb',
    tokenEstimate: 10,
    tools: [
        { name: 'read', source: 'native', access: 'read', offered: true },
        { name: 'memory_search', source: 'platform', access: 'read', offered: true },
    ],
    sections: [
        { id: 'preamble', label: 'Preamble', included: true, tokens: 2, text: 'a' },
        { id: 'memory', label: 'Memory', included: true, tokens: 2, text: 'b' },
    ],
    ...over,
});

describe('diffPreviews', () => {
    it('says when two previews are the same', () => {
        expect(diffPreviews(preview(), preview()).same).toBe(true);
    });

    it('reports gained and lost lines, tools and sections', () => {
        const diff = diffPreviews(
            preview(),
            preview({
                prompt: 'b\nc',
                tokenEstimate: 14,
                tools: [{ name: 'read', source: 'native', access: 'write', offered: false }],
                sections: [{ id: 'preamble', label: 'Preamble', included: true, tokens: 8, text: 'b' }],
            }),
        );
        expect(diff.removedLines).toEqual(['a']);
        expect(diff.addedLines).toEqual(['c']);
        expect(diff.removedTools).toEqual(['memory_search']);
        expect(diff.changedTools).toEqual([{ name: 'read', from: 'read', to: 'write · off' }]);
        expect(diff.removedSections).toEqual(['Memory']);
        expect(diff.changedSections).toEqual(['Preamble']);
        expect(diff.tokenDelta).toBe(4);
        expect(diff.same).toBe(false);
    });
});
