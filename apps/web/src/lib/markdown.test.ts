import { describe, expect, it } from 'vitest';
import { isSafeHref, langLabel, normalizeLang, parseInline, parseMarkdown, tokenizeCode } from './markdown';

describe('isSafeHref', () => {
    it('accepts web, mail and local addresses only', () => {
        expect(isSafeHref('https://example.com/a?b=1')).toBe(true);
        expect(isSafeHref('mailto:a@b.co')).toBe(true);
        expect(isSafeHref('/jobs/123')).toBe(true);
        expect(isSafeHref('javascript:alert(1)')).toBe(false);
        expect(isSafeHref('data:text/html;base64,AAAA')).toBe(false);
        expect(isSafeHref('//evil.example')).toBe(false);
    });
});

describe('parseInline', () => {
    it('reads bold, code and links', () => {
        expect(parseInline('a **b** `c` [d](https://x.io)')).toEqual([
            { type: 'text', text: 'a ' },
            { type: 'bold', text: 'b' },
            { type: 'text', text: ' ' },
            { type: 'code', text: 'c' },
            { type: 'text', text: ' ' },
            { type: 'link', text: 'd', href: 'https://x.io' },
        ]);
    });
    it('keeps unsafe links as plain text and never emits markup', () => {
        expect(parseInline('[x](javascript:alert(1))').every((part) => part.type === 'text')).toBe(true);
        expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([{ type: 'text', text: '<img src=x onerror=alert(1)>' }]);
    });
    it('links bare addresses without the trailing punctuation', () => {
        expect(parseInline('see https://x.io/a.')).toEqual([
            { type: 'text', text: 'see ' },
            { type: 'link', text: 'https://x.io/a', href: 'https://x.io/a' },
            { type: 'text', text: '.' },
        ]);
    });
});

describe('parseMarkdown', () => {
    it('splits paragraphs, headings, lists and code', () => {
        const blocks = parseMarkdown('# Title\n\nHello\nworld\n\n- one\n- two\n  more\n\n1. first\n2. second\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\nafter');
        expect(blocks.map((block) => block.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'code', 'paragraph']);
        expect(blocks[2]).toMatchObject({ type: 'list', ordered: false });
        expect(blocks[2]?.type === 'list' && blocks[2].items[1]).toEqual([{ type: 'text', text: 'two more' }]);
        expect(blocks[3]).toMatchObject({ type: 'list', ordered: true });
        expect(blocks[4]).toEqual({ type: 'code', lang: 'ts', text: 'const a = 1;\n\nconst b = 2;' });
    });
    it('closes an unterminated code fence at the end', () => {
        expect(parseMarkdown('```\nabc')).toEqual([{ type: 'code', lang: '', text: 'abc' }]);
    });
    it('caps heading depth and handles empty input', () => {
        expect(parseMarkdown('###### deep')[0]).toMatchObject({ type: 'heading', level: 3 });
        expect(parseMarkdown('  \n')).toEqual([]);
    });
});

describe('parseMarkdown: tables, quotes, tasks, rules', () => {
    it('reads a table with alignment and pads short rows', () => {
        const [table] = parseMarkdown('| Name | Qty |\n|:--|--:|\n| a | 1 |\n| b |');
        expect(table).toMatchObject({ type: 'table', align: ['left', 'right'] });
        if (table?.type !== 'table') throw new Error('not a table');
        expect(table.head).toHaveLength(2);
        expect(table.rows).toHaveLength(2);
        expect(table.rows[1]?.[1]).toEqual([]);
    });
    it('does not mistake a pipe in a paragraph for a table', () => {
        expect(parseMarkdown('a | b\nc')[0]?.type).toBe('paragraph');
    });
    it('reads blockquotes recursively', () => {
        const [quote] = parseMarkdown('> # Note\n> be **careful**');
        expect(quote?.type === 'quote' && quote.blocks.map((block) => block.type)).toEqual(['heading', 'paragraph']);
    });
    it('reads task lists and horizontal rules', () => {
        const blocks = parseMarkdown('- [x] done\n- [ ] todo\n- plain\n\n---\n\nend');
        expect(blocks[0]).toMatchObject({ type: 'list', checks: [true, false, null] });
        expect(blocks[1]).toEqual({ type: 'rule' });
    });
    it('reads italic and strikethrough without eating list markers or math', () => {
        expect(parseInline('a *b* ~~c~~')).toEqual([{ type: 'text', text: 'a ' }, { type: 'italic', text: 'b' }, { type: 'text', text: ' ' }, { type: 'strike', text: 'c' }]);
        expect(parseInline('2 * 3 * 4').every((part) => part.type === 'text')).toBe(true);
    });
});

describe('tokenizeCode', () => {
    const joined = (lang: string, text: string) => tokenizeCode(lang, text).map((token) => token.text).join('');
    it('never loses or changes text', () => {
        for (const [lang, text] of [['json', '{"a": [1, true, null]}'], ['ts', 'const a = `x${1}`; // hi\n/* b */'], ['bash', 'echo "$HOME" --flag # c'], ['diff', '@@ -1 +1 @@\n-a\n+b\n c'], ['zzz', 'whatever']] as const) {
            expect(joined(lang, text)).toBe(text);
        }
    });
    it('classifies json keys, strings, numbers and literals', () => {
        const kinds = Object.fromEntries(tokenizeCode('json', '{"k": "v", "n": 3, "t": true}').filter((token) => token.kind !== 'plain').map((token) => [token.text, token.kind]));
        expect(kinds).toMatchObject({ '"k"': 'key', '"v"': 'string', '3': 'number', true: 'literal' });
    });
    it('classifies ts keywords and comments, bash variables and flags, diff lines', () => {
        expect(tokenizeCode('typescript', 'const x = 1 // c').map((token) => token.kind)).toEqual(['keyword', 'plain', 'number', 'plain', 'comment']);
        expect(tokenizeCode('sh', 'ls -la $HOME').filter((token) => token.kind !== 'plain').map((token) => token.kind)).toEqual(['flag', 'variable']);
        expect(tokenizeCode('diff', '+a\n-b\n c').map((token) => token.kind)).toEqual(['add', 'del', 'plain']);
    });
    it('normalizes language names', () => {
        expect(normalizeLang('TSX')).toBe('ts');
        expect(normalizeLang('')).toBe('plain');
        expect(langLabel('')).toBe('text');
        expect(langLabel('JSON')).toBe('json');
    });
});
