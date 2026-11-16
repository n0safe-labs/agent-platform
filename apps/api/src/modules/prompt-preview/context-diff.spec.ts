import { describe, expect, it } from 'vitest';
import { diffContext, type ContextSnapshot } from './context-diff';

const snapshot = (over: Partial<ContextSnapshot> = {}): ContextSnapshot => ({
    jobId: 'job-1',
    repository: 'acme/app',
    role: 'issue_solver',
    prompt: 'You solve issues.\n## Memory\nA fact.',
    tokenEstimate: 100,
    tools: [
        { name: 'read', source: 'native', access: 'read', offered: true },
        { name: 'memory_search', source: 'platform', access: 'read', offered: true },
    ],
    sections: [
        { id: 'preamble', label: 'Preamble', included: true, tokens: 4, text: 'You solve issues.' },
        { id: 'memory', label: 'Memory', included: true, tokens: 3, text: 'A fact.' },
    ],
    ...over,
});

describe('diffContext', () => {
    it('reports an unchanged prompt and tool set', () => {
        const diff = diffContext(snapshot(), snapshot({ jobId: 'job-2' }));
        expect(diff.changed).toBe(false);
        expect(diff.prompt.same).toBe(true);
        expect(diff.tokens.delta).toBe(0);
        expect(diff.a.jobId).toBe('job-1');
        expect(diff.b.jobId).toBe('job-2');
    });

    it('reports gained and lost prompt lines as a multiset', () => {
        const diff = diffContext(
            snapshot({ prompt: 'a\nb\nb' }),
            snapshot({ prompt: 'b\na\nc' }),
        );
        expect(diff.prompt.removed).toEqual(['b']);
        expect(diff.prompt.added).toEqual(['c']);
        expect(diff.prompt.lines).toEqual({ a: 3, b: 3 });
        expect(diff.changed).toBe(true);
    });

    it('reports changed, added and removed sections', () => {
        const diff = diffContext(
            snapshot(),
            snapshot({
                sections: [
                    { id: 'preamble', label: 'Preamble', included: true, tokens: 9, text: 'You solve issues carefully.' },
                    { id: 'knowledge', label: 'Knowledge', included: true, tokens: 5, text: 'Docs' },
                ],
            }),
        );
        expect(diff.sections.removed.map((section) => section.id)).toEqual(['memory']);
        expect(diff.sections.added.map((section) => section.id)).toEqual(['knowledge']);
        expect(diff.sections.changed.map((section) => section.id)).toEqual(['preamble']);
    });

    it('reports tools a run gained, lost or whose access changed', () => {
        const diff = diffContext(
            snapshot(),
            snapshot({
                tools: [
                    { name: 'read', source: 'native', access: 'write', offered: true },
                    { name: 'shell', source: 'native', access: 'write', offered: false },
                ],
            }),
        );
        expect(diff.tools.changed).toEqual([{ name: 'read', source: 'native', a: { access: 'read', offered: true }, b: { access: 'write', offered: true } }]);
        expect(diff.tools.removed.map((tool) => tool.name)).toEqual(['memory_search']);
        expect(diff.tools.added.map((tool) => tool.name)).toEqual(['shell']);
    });

    it('computes the token delta between the two previews', () => {
        const diff = diffContext(snapshot({ tokenEstimate: 100 }), snapshot({ tokenEstimate: 140 }));
        expect(diff.tokens).toEqual({ a: 100, b: 140, delta: 40 });
    });
});
