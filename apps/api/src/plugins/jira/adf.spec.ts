import { describe, expect, it } from 'vitest';
import { adfToText, inline, markdownToAdf, markerParagraph, markerToken } from './adf';

describe('markdownToAdf', () => {
    it('renders the status comment the platform writes: bold, links, quotes and a footer', () => {
        const doc = markdownToAdf(
            '✅ **Atlas** finished and opened a draft pull request: https://github.com/acme/app/pull/3\n\n**Summary**\n\nCached the lookup\n\n> failed once\n\n_Job `abcdef12` · never merged automatically · [details](http://dash/jobs/1)_',
        );
        expect(doc.version).toBe(1);
        expect(doc.type).toBe('doc');
        const first = doc.content[0].content!;
        expect(first.find((node) => node.marks?.[0]?.type === 'strong')?.text).toBe('Atlas');
        expect(first.find((node) => node.marks?.[0]?.type === 'link')?.marks?.[0].attrs?.href).toBe('https://github.com/acme/app/pull/3');
        expect(doc.content.some((node) => node.type === 'blockquote')).toBe(true);
    });

    it('lists, headings and fenced code', () => {
        const doc = markdownToAdf('## Plan\n- one\n- two\n\n```ts\nconst a = 1;\n```');
        expect(doc.content.map((node) => node.type)).toEqual(['heading', 'bulletList', 'codeBlock']);
        expect(doc.content[1].content).toHaveLength(2);
        expect(doc.content[2]).toMatchObject({ attrs: { language: 'ts' }, content: [{ text: 'const a = 1;' }] });
    });

    it('drops the platform\'s HTML comment markers and never produces an invalid empty document', () => {
        const doc = markdownToAdf('<!-- agent-platform:job:1 -->');
        expect(doc.content).toEqual([{ type: 'paragraph', content: [] }]);
    });

    it('inline forms', () => {
        expect(inline('a `b` c').map((node) => node.marks?.[0]?.type ?? 'plain')).toEqual(['plain', 'code', 'plain']);
        expect(inline('see [docs](https://x.io/a) now')[1]).toMatchObject({ text: 'docs', marks: [{ type: 'link', attrs: { href: 'https://x.io/a' } }] });
        expect(inline('no markup here')).toEqual([{ type: 'text', text: 'no markup here' }]);
    });

    it('the marker paragraph is searchable text', () => {
        expect(markerToken('<!-- agent-platform:job:abc -->')).toBe('agent-platform:job:abc');
        expect(markerParagraph('<!-- agent-platform:job:abc -->').content![0]).toMatchObject({ text: 'agent-platform:job:abc', marks: [{ type: 'code' }] });
    });
});

describe('adfToText', () => {
    const doc = (content: unknown[]) => ({ version: 1, type: 'doc', content });

    it('turns a mention of the bot into its handle so the core recognises it', () => {
        const body = doc([
            { type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'acc-bot', text: '@Atlas Bot' } }, { type: 'text', text: ' please make this faster' }] },
        ]);
        expect(adfToText(body, { botAccountId: 'acc-bot', botHandle: '@atlas' })).toBe('@atlas please make this faster');
    });

    it('other mentions stay as their names', () => {
        const body = doc([{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'acc-1', text: '@Alice' } }, { type: 'text', text: ' fyi' }] }]);
        expect(adfToText(body, { botAccountId: 'acc-bot', botHandle: '@atlas' })).toBe('@Alice fyi');
    });

    it('keeps paragraphs, list items and hard breaks apart', () => {
        const body = doc([
            { type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }] },
            { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }, { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }] }] },
        ]);
        expect(adfToText(body)).toBe('one\ntwo\na\n\nb');
    });

    it('string bodies (older webhooks) use [~accountid:ID] mentions', () => {
        expect(adfToText('[~accountid:acc-bot] do it', { botAccountId: 'acc-bot', botHandle: '@atlas' })).toBe('@atlas do it');
        expect(adfToText('[~accountid:other] hi', { botAccountId: 'acc-bot', botHandle: '@atlas' })).toBe('@other hi');
    });

    it('is safe on garbage', () => {
        expect(adfToText(null)).toBe('');
        expect(adfToText(42)).toBe('');
        expect(adfToText({ type: 'doc' })).toBe('');
    });

    it('cards and links expose their address', () => {
        expect(adfToText(doc([{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://github.com/acme/app/pull/3' } }] }]))).toBe('https://github.com/acme/app/pull/3');
    });
});
