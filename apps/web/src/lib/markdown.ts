/**
 * A deliberately small markdown reader for assistant replies: paragraphs, headings, lists, fenced code, bold, inline code and
 * links. It returns data, never HTML, so the renderer can only ever produce React elements: everything else is plain text.
 */

export type Inline =
    | { type: 'text'; text: string }
    | { type: 'bold'; text: string }
    | { type: 'italic'; text: string }
    | { type: 'strike'; text: string }
    | { type: 'code'; text: string }
    | { type: 'link'; text: string; href: string };

export type Block =
    | { type: 'paragraph'; inlines: Inline[] }
    | { type: 'heading'; level: 1 | 2 | 3; inlines: Inline[] }
    /** `checks[i]` is true/false for a task item (`- [x]`), null for a plain item. */
    | { type: 'list'; ordered: boolean; items: Inline[][]; checks: Array<boolean | null> }
    | { type: 'code'; lang: string; text: string }
    | { type: 'quote'; blocks: Block[] }
    | { type: 'table'; head: Inline[][]; align: Array<Align>; rows: Inline[][][] }
    | { type: 'rule' };

export type Align = 'left' | 'center' | 'right' | null;

/** Only web links, mail links and addresses on this dashboard: never `javascript:` or `data:`. */
export function isSafeHref(href: string): boolean {
    const value = href.trim();
    if (/^https?:\/\/[^\s]+$/i.test(value)) return true;
    if (/^mailto:[^\s]+$/i.test(value)) return true;
    return value.startsWith('/') && !value.startsWith('//') && !/\s/.test(value);
}

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()[\]]+)/g;
const TRAILING = /[.,;:!?'"]+$/;

export function parseInline(text: string): Inline[] {
    const out: Inline[] = [];
    const pushText = (value: string) => {
        if (!value) return;
        const last = out[out.length - 1];
        if (last?.type === 'text') last.text += value;
        else out.push({ type: 'text', text: value });
    };
    let cursor = 0;
    for (const match of text.matchAll(INLINE)) {
        const index = match.index ?? 0;
        pushText(text.slice(cursor, index));
        cursor = index + match[0].length;
        if (match[1] !== undefined) out.push({ type: 'code', text: match[1] });
        else if (match[2] !== undefined || match[3] !== undefined) out.push({ type: 'bold', text: (match[2] ?? match[3]) as string });
        else if (match[4] !== undefined) out.push({ type: 'strike', text: match[4] });
        else if (match[5] !== undefined) out.push({ type: 'italic', text: match[5] });
        else if (match[6] !== undefined && match[7] !== undefined) {
            if (isSafeHref(match[7])) out.push({ type: 'link', text: match[6], href: match[7] });
            else pushText(match[6]);
        } else if (match[8] !== undefined) {
            const trail = TRAILING.exec(match[8])?.[0] ?? '';
            const url = trail ? match[8].slice(0, -trail.length) : match[8];
            out.push({ type: 'link', text: url, href: url });
            pushText(trail);
        }
    }
    pushText(text.slice(cursor));
    return out;
}

const FENCE = /^\s*```\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/** Cells of one table row; escaped pipes stay in the cell. */
export function splitRow(line: string): string[] {
    let value = line.trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);
    return value.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function alignOf(cell: string): Align {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
}

const isTableStart = (line: string, next: string | undefined) => line.includes('|') && next !== undefined && next.includes('-') && TABLE_DELIMITER.test(next);

export function parseMarkdown(source: string): Block[] {
    return parseLines(source.replace(/\r\n?/g, '\n').split('\n'));
}

function parseLines(lines: string[]): Block[] {
    const blocks: Block[] = [];
    let paragraph: string[] = [];
    const flush = () => {
        if (paragraph.length) blocks.push({ type: 'paragraph', inlines: parseInline(paragraph.join('\n')) });
        paragraph = [];
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        const fence = FENCE.exec(line);
        if (fence) {
            flush();
            const body: string[] = [];
            i++;
            while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? '')) body.push(lines[i++] ?? '');
            blocks.push({ type: 'code', lang: fence[1] ?? '', text: body.join('\n') });
            continue;
        }
        if (!line.trim()) {
            flush();
            continue;
        }
        const heading = HEADING.exec(line);
        if (heading) {
            flush();
            blocks.push({ type: 'heading', level: Math.min((heading[1] ?? '#').length, 3) as 1 | 2 | 3, inlines: parseInline(heading[2] ?? '') });
            continue;
        }
        if (RULE.test(line) && !ITEM.test(line)) {
            flush();
            blocks.push({ type: 'rule' });
            continue;
        }
        if (QUOTE.test(line)) {
            flush();
            const inner: string[] = [];
            while (i < lines.length) {
                const quoted = QUOTE.exec(lines[i] ?? '');
                if (!quoted) break;
                inner.push(quoted[1] ?? '');
                i++;
            }
            i--;
            blocks.push({ type: 'quote', blocks: parseLines(inner) });
            continue;
        }
        if (isTableStart(line, lines[i + 1])) {
            flush();
            const head = splitRow(line);
            const align = splitRow(lines[i + 1] ?? '').map(alignOf);
            const rows: Inline[][][] = [];
            i += 2;
            while (i < lines.length && (lines[i] ?? '').trim() && (lines[i] ?? '').includes('|')) {
                const cells = splitRow(lines[i] ?? '');
                rows.push(head.map((_, at) => parseInline(cells[at] ?? '')));
                i++;
            }
            i--;
            blocks.push({ type: 'table', head: head.map((cell) => parseInline(cell)), align: head.map((_, at) => align[at] ?? null), rows });
            continue;
        }
        const item = ITEM.exec(line);
        if (item) {
            flush();
            const ordered = /\d/.test(item[2] ?? '');
            const raw: string[] = [];
            while (i < lines.length) {
                const current = lines[i] ?? '';
                const next = ITEM.exec(current);
                if (next && /\d/.test(next[2] ?? '') === ordered) raw.push(next[3] ?? '');
                else if (raw.length && current.trim() && /^\s{2,}\S/.test(current) && !next) raw[raw.length - 1] += ` ${current.trim()}`;
                else break;
                i++;
            }
            i--;
            const checks: Array<boolean | null> = [];
            const items = raw.map((entry) => {
                const task = TASK.exec(entry);
                checks.push(task ? task[1] !== ' ' : null);
                return parseInline(task ? (task[2] ?? '') : entry);
            });
            blocks.push({ type: 'list', ordered, items, checks });
            continue;
        }
        paragraph.push(line);
    }
    flush();
    return blocks;
}

// ---------------------------------------------------------------------------------------------------------------------
// Syntax tinting: a tiny tokenizer per language. It only classifies text, the renderer decides colours.

export type TokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'key' | 'literal' | 'variable' | 'flag' | 'add' | 'del' | 'hunk';
export interface Token {
    kind: TokenKind;
    text: string;
}

export type CodeLang = 'json' | 'ts' | 'js' | 'bash' | 'diff' | 'plain';

const LANG_ALIAS: Record<string, CodeLang> = {
    json: 'json', jsonc: 'json', json5: 'json',
    ts: 'ts', typescript: 'ts', tsx: 'ts',
    js: 'js', javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
    bash: 'bash', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash',
    diff: 'diff', patch: 'diff',
};

export function normalizeLang(lang: string): CodeLang {
    return LANG_ALIAS[lang.trim().toLowerCase()] ?? 'plain';
}

const JS_KEYWORDS = 'const let var function return if else for while do switch case break continue new class extends import export from default async await try catch finally throw typeof instanceof in of this super static interface type enum implements readonly public private protected as void yield';
const BASH_KEYWORDS = 'if then else elif fi for while do done case esac in function return export local echo cd exit set source';
const KEYWORDS: Record<CodeLang, Set<string>> = {
    json: new Set(),
    ts: new Set(JS_KEYWORDS.split(' ')),
    js: new Set(JS_KEYWORDS.split(' ')),
    bash: new Set(BASH_KEYWORDS.split(' ')),
    diff: new Set(),
    plain: new Set(),
};
const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN']);

const RULES: Record<'json' | 'js' | 'bash', Array<[TokenKind | 'word', RegExp]>> = {
    json: [
        ['key', /"(?:[^"\\\n]|\\.)*"(?=\s*:)/y],
        ['string', /"(?:[^"\\\n]|\\.)*"/y],
        ['number', /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y],
        ['word', /[A-Za-z_]+/y],
    ],
    js: [
        ['comment', /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y],
        ['string', /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`/y],
        ['number', /\b\d+(?:\.\d+)?\b/y],
        ['word', /[A-Za-z_$][\w$]*/y],
    ],
    bash: [
        ['comment', /(?:^|(?<=\s))#[^\n]*/y],
        ['string', /"(?:[^"\\]|\\[\s\S])*"|'[^']*'/y],
        ['variable', /\$(?:\{[^}\n]*\}|\w+|[?#@*!$])/y],
        ['flag', /(?<=\s|^)--?[A-Za-z][\w-]*/y],
        ['number', /\b\d+\b/y],
        ['word', /[A-Za-z_][\w-]*/y],
    ],
};

function pushToken(out: Token[], kind: TokenKind, text: string) {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
}

function tokenizeDiff(text: string): Token[] {
    const out: Token[] = [];
    const lines = text.split('\n');
    lines.forEach((line, index) => {
        const kind: TokenKind = line.startsWith('@@') ? 'hunk' : /^(\+\+\+|---)/.test(line) ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'plain';
        pushToken(out, kind, index < lines.length - 1 ? `${line}\n` : line);
    });
    return out;
}

/** Splits code into classified runs; joining the token texts always gives the input back. */
export function tokenizeCode(lang: string, text: string): Token[] {
    const language = normalizeLang(lang);
    if (language === 'plain') return text ? [{ kind: 'plain', text }] : [];
    if (language === 'diff') return tokenizeDiff(text);
    const rules = RULES[language === 'ts' ? 'js' : language];
    const keywords = KEYWORDS[language];
    const out: Token[] = [];
    let at = 0;
    while (at < text.length) {
        let matched = false;
        for (const [kind, pattern] of rules) {
            pattern.lastIndex = at;
            const found = pattern.exec(text);
            if (!found || found.index !== at || !found[0]) continue;
            const value = found[0];
            if (kind === 'word') pushToken(out, LITERALS.has(value) ? 'literal' : keywords.has(value) ? 'keyword' : 'plain', value);
            else pushToken(out, kind, value);
            at += value.length;
            matched = true;
            break;
        }
        if (!matched) {
            pushToken(out, 'plain', text[at] ?? '');
            at += 1;
        }
    }
    return out;
}

/** The label shown on a code block: the language as written, or "text". */
export function langLabel(lang: string): string {
    const value = lang.trim();
    return value ? value.toLowerCase() : 'text';
}
