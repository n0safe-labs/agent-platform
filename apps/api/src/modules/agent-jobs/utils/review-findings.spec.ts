import { describe, expect, it } from 'vitest';
import { parseReviewFindings, renderReviewSummary, reviewConclusion, sortFindings, stripReviewBlocks } from './review-findings';

const block = (json: unknown) => 'Here is my review.\n\n```agent-review\n' + JSON.stringify(json) + '\n```\n';

describe('parseReviewFindings', () => {
    it('reads the summary and the findings, and keeps the narrative out of them', () => {
        const parsed = parseReviewFindings(
            block({
                summary: 'Two problems.',
                findings: [
                    { severity: 'critical', title: 'Null deref', body: 'a.b.c is undefined when x is missing', file: 'src/a.ts', line: 12 },
                    { severity: 'info', title: 'Naming', body: 'prefer a clearer name', file: 'src/b.ts' },
                ],
            }),
        );
        expect(parsed.summary).toBe('Two problems.');
        expect(parsed.findings).toHaveLength(2);
        expect(parsed.findings[0]).toMatchObject({ severity: 'critical', file: 'src/a.ts', line: 12 });
        expect(parsed.findings[1].line).toBeUndefined();
        expect(parsed.problems).toEqual([]);
    });

    it('accepts a suggestion and a numeric line given as a string', () => {
        const parsed = parseReviewFindings(
            block({ summary: '', findings: [{ severity: 'major', title: 'Off by one', body: 'b', file: 'x.ts', line: '9', suggestion: 'i < n' }] }),
        );
        expect(parsed.findings[0]).toMatchObject({ line: 9, suggestion: 'i < n' });
    });

    it('never drops a finding because of a bad path: it becomes summary-only', () => {
        const parsed = parseReviewFindings(
            block({ summary: 's', findings: [{ severity: 'major', title: 'Escape', body: 'b', file: '../../etc/passwd', line: 3 }] }),
        );
        expect(parsed.findings[0]).toMatchObject({ file: '', title: 'Escape' });
        expect(parsed.findings[0].line).toBeUndefined();
        expect(parsed.problems[0]).toContain('invalid path');
    });

    it('reports unusable blocks instead of throwing', () => {
        expect(parseReviewFindings('```agent-review\nnot json\n```').problems[0]).toContain('not valid JSON');
        expect(parseReviewFindings(block({ summary: 's', findings: [{ severity: 'nope', title: 't', body: 'b', file: 'a.ts' }] })).problems[0]).toContain('finding #1');
        expect(parseReviewFindings('no block at all')).toMatchObject({ summary: '', findings: [], problems: [] });
        expect(parseReviewFindings(null)).toMatchObject({ findings: [] });
    });

    it('an empty findings list is a valid review', () => {
        const parsed = parseReviewFindings(block({ summary: 'Looks good.', findings: [] }));
        expect(parsed.findings).toEqual([]);
        expect(reviewConclusion(parsed.findings)).toBe('success');
    });

    it('the block is removed from the narrative', () => {
        expect(stripReviewBlocks(block({ summary: 's', findings: [] }))).toBe('Here is my review.');
    });
});

describe('review verdict and ordering', () => {
    const finding = (severity: 'critical' | 'major' | 'minor' | 'info', file = 'a.ts', line?: number) => ({ severity, title: severity, body: 'b', file, line });

    it('only critical and major block a merge, so nits never fail a required check', () => {
        expect(reviewConclusion([finding('major')])).toBe('failure');
        expect(reviewConclusion([finding('minor'), finding('info')])).toBe('success');
    });

    it('sorts worst first, then by file and line', () => {
        const sorted = sortFindings([finding('info', 'b.ts'), finding('critical', 'z.ts'), finding('minor', 'a.ts', 9), finding('minor', 'a.ts', 2)]);
        expect(sorted.map((entry) => `${entry.severity}:${entry.file}:${entry.line ?? ''}`)).toEqual(['critical:z.ts:', 'minor:a.ts:2', 'minor:a.ts:9', 'info:b.ts:']);
    });
});

describe('renderReviewSummary', () => {
    it('tallies by severity, lists findings with their location and says what could not be used', () => {
        const body = renderReviewSummary({
            botName: 'Atlas',
            summary: 'Mostly fine.',
            findings: [
                { severity: 'major', title: 'Leak', body: 'b', file: 'src/a.ts', line: 4 },
                { severity: 'minor', title: 'Style', body: 'b', file: '' },
            ],
            inlinePosted: 1,
            problems: ['finding #2 is invalid'],
        });
        expect(body).toContain('## Review by Atlas');
        expect(body).toContain('🟧 1 major · 🟨 1 minor');
        expect(body).toContain('`src/a.ts:4`');
        expect(body).toContain('1 finding could not be attached to a line');
        expect(body).toContain('1 inline comment posted');
        expect(body).toContain('### Findings the platform could not use');
    });

    it('says so plainly when nothing was found', () => {
        expect(renderReviewSummary({ botName: 'Atlas', summary: '', findings: [], inlinePosted: 0 })).toContain('No problems found.');
    });
});
