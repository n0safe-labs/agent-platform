import { describe, expect, it } from 'vitest';
import { chunkDocument } from './chunker';

describe('chunkDocument', () => {
    it('keeps the heading trail in the title', () => {
        const chunks = chunkDocument('Runbook', '# Deploy\nintro\n\n## Rollback\nrun the script\n\n# Alerts\npage someone');
        expect(chunks.map((c) => c.title)).toEqual(['Runbook › Deploy', 'Runbook › Deploy › Rollback', 'Runbook › Alerts']);
        expect(chunks[1].text).toBe('run the script');
        expect(chunks.map((c) => c.ord)).toEqual([0, 1, 2]);
    });

    it('does not treat a # line inside a code fence as a heading', () => {
        const chunks = chunkDocument('Doc', '# A\n```\n# not a heading\n```\nafter');
        expect(chunks).toHaveLength(1);
        expect(chunks[0].text).toContain('# not a heading');
    });

    it('packs paragraphs up to the size and overlaps consecutive chunks', () => {
        const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} ${'word '.repeat(40)}`.trim());
        const chunks = chunkDocument('T', paragraphs.join('\n\n'), { size: 500, overlap: 60 });
        expect(chunks.length).toBeGreaterThan(2);
        for (const chunk of chunks) expect(chunk.text.length).toBeLessThanOrEqual(500 + 60 + 2);
        const first = chunks[0].text;
        const second = chunks[1].text;
        expect(first.includes(second.slice(0, 15))).toBe(true);
    });

    it('splits one huge paragraph', () => {
        const chunks = chunkDocument('T', 'sentence number one. '.repeat(300), { size: 900, overlap: 100 });
        expect(chunks.length).toBeGreaterThan(5);
        for (const chunk of chunks) expect(chunk.text.length).toBeLessThanOrEqual(1010);
    });

    it('caps chunks per document and characters per document', () => {
        const big = Array.from({ length: 2000 }, (_, i) => `line ${i} ${'x'.repeat(200)}`).join('\n\n');
        expect(chunkDocument('T', big, { maxChars: 10_000_000 }).length).toBe(300);
        const capped = chunkDocument('T', 'a '.repeat(500_000), { maxChunks: 10_000 });
        expect(capped.reduce((sum, c) => sum + c.text.length, 0)).toBeLessThan(260_000);
    });

    it('returns nothing for an empty page', () => {
        expect(chunkDocument('T', '  \n\n ')).toEqual([]);
    });
});
