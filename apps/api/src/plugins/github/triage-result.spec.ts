import { describe, expect, it } from 'vitest';
import { parseTriageBlock } from './triage-result';

const block = (body: string) => `Here is my decision.\n\n<triage>\n${body}\n</triage>\n\nNothing else.`;

describe('parseTriageBlock', () => {
    it('reads a complete block and strips the marker characters', () => {
        expect(
            parseTriageBlock(block('priority: P1\nlabels: bug, needs-triage, bug\nassignee: @octocat\nrationale: The checkout crashes on retry.')),
        ).toEqual({ priority: 'P1', labels: ['bug', 'needs-triage'], assignee: 'octocat', rationale: 'The checkout crashes on retry.' });
    });

    it('treats none as no assignee and no labels', () => {
        expect(parseTriageBlock(block('priority: P3\nlabels: none\nassignee: none\nrationale: Documentation only.'))).toEqual({
            priority: 'P3',
            labels: [],
            assignee: null,
            rationale: 'Documentation only.',
        });
    });

    it('lower-cases the priority key but not the value', () => {
        expect(parseTriageBlock(block('Priority: p0\nLabels: urgent\nAssignee: NONE\nRationale: Data loss.'))?.priority).toBe('P0');
    });

    it.each([
        ['no block at all', 'Triage done: looks fine.'],
        ['an empty block', '<triage>\n</triage>'],
        ['an unknown priority', block('priority: P9\nlabels: bug\nassignee: none\nrationale: no')],
        ['a missing rationale', block('priority: P1\nlabels: bug\nassignee: none')],
        ['a missing labels line', block('priority: P1\nassignee: none\nrationale: no')],
        ['the same key twice', block('priority: P1\npriority: P2\nlabels: bug\nassignee: none\nrationale: no')],
    ])('refuses %s', (_name, text) => {
        expect(parseTriageBlock(text)).toBeNull();
    });

    it('refuses a text holding two blocks: the answer must be unambiguous', () => {
        expect(parseTriageBlock(block('priority: P1\nlabels: a\nassignee: none\nrationale: one') + block('priority: P2\nlabels: b\nassignee: none\nrationale: two'))).toBeNull();
    });

    it('handles a null or empty result', () => {
        expect(parseTriageBlock(null)).toBeNull();
        expect(parseTriageBlock('')).toBeNull();
    });
});
