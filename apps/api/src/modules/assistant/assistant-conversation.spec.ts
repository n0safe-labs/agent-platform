import { describe, expect, it } from 'vitest';
import { buildMarkdown, cardText, cleanTitle, exportFilename, extractSuggestions, placeholderTitle, slugify } from './assistant-conversation';

describe('suggestions', () => {
    it('parses and strips a trailing suggestions block', () => {
        const out = extractSuggestions('Done.\n\n```suggestions\n["Review it", "Show the checks"]\n```');
        expect(out).toEqual({ text: 'Done.', suggestions: ['Review it', 'Show the checks'] });
    });

    it('keeps at most 3, trims to 60 characters, drops duplicates and non-strings', () => {
        const long = 'x'.repeat(100);
        const out = extractSuggestions(`ok\n\`\`\`suggestions\n["a", "A", 3, "${long}", "b", "c"]\n\`\`\``);
        expect(out.suggestions).toHaveLength(3);
        expect(out.suggestions[0]).toBe('a');
        expect(out.suggestions[1]!.length).toBeLessThanOrEqual(60);
        expect(out.suggestions[2]).toBe('b');
    });

    it('strips an unreadable block without suggestions and leaves other text alone', () => {
        expect(extractSuggestions('ok\n```suggestions\nnot json\n```')).toEqual({ text: 'ok', suggestions: [] });
        expect(extractSuggestions('no block here')).toEqual({ text: 'no block here', suggestions: [] });
        expect(extractSuggestions('code:\n```ts\nx\n```')).toEqual({ text: 'code:\n```ts\nx\n```', suggestions: [] });
    });
});

describe('titles', () => {
    it('the placeholder is the first 60 characters', () => {
        expect(placeholderTitle(`  ${'a'.repeat(80)}`)).toHaveLength(60);
    });

    it('cleans a model title to 3-7 words without quotes or closing punctuation', () => {
        expect(cleanTitle('"Review of the latest deployer pull request."')).toBe('Review of the latest deployer pull request');
        expect(cleanTitle('Title: Why did the nightly job fail and what to do next')).toBe('Why did the nightly job fail and');
        expect(cleanTitle('\n  **Staging test run**  \nextra')).toBe('Staging test run');
        expect(cleanTitle('Hi')).toBeNull();
        expect(cleanTitle('   ')).toBeNull();
    });
});

describe('export', () => {
    it('slugifies and builds the filename from title and date', () => {
        expect(slugify('Review: Déployer PR #12!')).toBe('review-deployer-pr-12');
        expect(slugify('???')).toBe('conversation');
        expect(exportFilename('Latest PR of deployer', new Date('2026-11-13T08:00:00Z'))).toBe('latest-pr-of-deployer-2026-11-13.md');
    });

    it('summarizes cards as text', () => {
        const pr = { number: 12, title: 'Fix login', author: 'sam', state: 'open' as const, draft: false, updatedAt: '', url: '', headRef: 'f', baseRef: 'main', checks: null, labels: [] };
        expect(cardText({ type: 'pull_requests', repository: 'o/n', state: 'all', items: [pr] })).toBe('Pull requests of o/n: #12 Fix login (open, sam)');
        expect(cardText({ type: 'pull_requests', repository: 'o/n', state: 'all', items: [] })).toBe('No pull requests in o/n.');
        expect(cardText({ type: 'proposal', kind: 'review', title: 'Review o/n#12', summary: 'Start it', details: [], status: 'confirmed', jobId: 'j1', error: null })).toContain('confirmed, job j1');
        expect(cardText({ type: 'stats', title: 'Today', items: [{ label: 'Jobs', value: '3', hint: null }] })).toBe('Today: Jobs 3');
    });

    it('writes a readable transcript with tool steps as bullets', () => {
        const md = buildMarkdown({
            title: 'Latest PR',
            createdAt: new Date('2026-11-13T08:00:00Z'),
            rows: [
                { role: 'user', content: 'latest pr of deployer?', toolName: null, tool: null, createdAt: '' },
                { role: 'assistant', content: '', toolName: null, tool: null, createdAt: '' },
                { role: 'tool', content: 'x', toolName: 'list_pull_requests', tool: { label: 'Listed pull requests of o/n', status: 'ok', error: null, card: { type: 'pull_requests', repository: 'o/n', state: 'all', items: [] } }, createdAt: '' },
                { role: 'tool', content: 'x', toolName: 'get_checks', tool: { label: 'Read checks', status: 'error', error: 'no host', card: null }, createdAt: '' },
                { role: 'assistant', content: 'It is #12.', toolName: null, tool: null, createdAt: '' },
            ],
        });
        expect(md).toBe(['# Latest PR', '', '_2026-11-13_', '', '## You', '', 'latest pr of deployer?', '', '- Listed pull requests of o/n', '  - No pull requests in o/n.', '- Read checks (failed): no host', '', '## Assistant', '', 'It is #12.', ''].join('\n'));
    });
});
