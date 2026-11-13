/**
 * A small, dependency-free HTML to readable-markdown converter: enough to index documentation pages. It reads the markup in
 * one linear pass (no regex over the whole page, so a hostile page cannot make it slow), drops scripts, styles, navigation,
 * footers and sidebars, and keeps headings, lists, code and the text of links.
 */
export interface ConvertedPage {
    title: string;
    text: string;
    /** Every `href` on the page, as written (resolve them against the page URL). */
    links: string[];
}

const ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '-', ndash: '-', hellip: '...', copy: '(c)', laquo: '<<', raquo: '>>',
    lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', bull: '-', middot: '-', times: 'x', rarr: '->', larr: '<-',
};

export function decodeEntities(text: string): string {
    if (!text.includes('&')) return text;
    return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
        if (name[0] === '#') {
            const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return ' ';
            return String.fromCodePoint(code);
        }
        return ENTITIES[name.toLowerCase()] ?? whole;
    });
}

/** Content of these is never text (the opening tag is followed by raw text up to its closing tag). */
const RAW = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'canvas']);
/** Page furniture: dropped with everything inside. */
const SKIP = new Set(['nav', 'footer', 'aside', 'head', 'select', 'button']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'ul', 'ol', 'dl', 'table', 'thead', 'tbody', 'blockquote', 'figure', 'figcaption', 'details', 'summary', 'form', 'fieldset', 'address']);

interface Tag {
    name: string;
    closing: boolean;
    attrs: string;
    end: number;
}

/** Reads the tag starting at `start` (a `<`), honouring quoted attribute values. Null when it is not a tag. */
function readTag(html: string, start: number): Tag | null {
    let i = start + 1;
    const closing = html[i] === '/';
    if (closing) i++;
    const nameStart = i;
    while (i < html.length && /[a-zA-Z0-9:-]/.test(html[i])) i++;
    if (i === nameStart || !/[a-zA-Z]/.test(html[nameStart])) return null;
    const name = html.slice(nameStart, i).toLowerCase();
    const attrsStart = i;
    let quote = '';
    // A tag longer than this is not markup: bounding the scan keeps unclosed quotes from making the pass quadratic.
    const limit = Math.min(html.length, start + 4096);
    for (; i < limit; i++) {
        const ch = html[i];
        if (quote) {
            if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') return { name, closing, attrs: html.slice(attrsStart, i), end: i + 1 };
    }
    return null;
}

function hrefOf(attrs: string): string | null {
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs);
    const value = match ? (match[1] ?? match[2] ?? match[3] ?? '') : '';
    return value ? decodeEntities(value).trim() : null;
}

const MAX_LINKS = 3000;

export function htmlToText(html: string): ConvertedPage {
    const lower = html.toLowerCase();
    // Prefer the page's own main content when it has one: that is where the documentation is.
    const focus = lower.includes('<main') ? 'main' : lower.includes('<article') ? 'article' : null;

    const out: string[] = [];
    const links: string[] = [];
    let title = '';
    let h1 = '';
    let capture: 'title' | 'h1' | null = null;
    let skipDepth = 0;
    let focusDepth = 0;
    let pre = 0;
    let i = 0;

    const emit = (value: string) => {
        if (skipDepth === 0 && (focus === null || focusDepth > 0)) out.push(value);
    };

    while (i < html.length) {
        const lt = html.indexOf('<', i);
        const textEnd = lt < 0 ? html.length : lt;
        if (textEnd > i) {
            const raw = decodeEntities(html.slice(i, textEnd));
            if (capture === 'title') title += raw;
            else if (skipDepth === 0) {
                if (capture === 'h1') h1 += raw;
                emit(pre ? raw : raw.replace(/\s+/g, ' '));
            }
            i = textEnd;
        }
        if (lt < 0) break;
        if (html.startsWith('<!--', i)) {
            const close = html.indexOf('-->', i + 4);
            i = close < 0 ? html.length : close + 3;
            continue;
        }
        const tag = readTag(html, i);
        if (!tag) {
            emit('<');
            i += 1;
            continue;
        }
        i = tag.end;
        const { name } = tag;

        if (!tag.closing && RAW.has(name)) {
            const close = lower.indexOf(`</${name}`, i);
            if (close < 0) break;
            const after = html.indexOf('>', close);
            i = after < 0 ? html.length : after + 1;
            continue;
        }
        if (name === 'title') {
            capture = tag.closing ? null : 'title';
            continue;
        }
        if (!tag.closing && name === 'a' && links.length < MAX_LINKS) {
            const href = hrefOf(tag.attrs);
            if (href) links.push(href);
        }
        if (SKIP.has(name) && !VOID.has(name)) {
            // `head` holds the title and is closed by `</head>` (or not at all): handled by depth like the rest.
            skipDepth = tag.closing ? Math.max(0, skipDepth - 1) : skipDepth + 1;
            continue;
        }
        if (name === focus) {
            if (!tag.closing) focusDepth++;
            else focusDepth = Math.max(0, focusDepth - 1);
        }
        if (/^h[1-6]$/.test(name)) {
            if (!tag.closing) {
                emit(`\n\n${'#'.repeat(Number(name[1]))} `);
                if (name === 'h1' && !h1 && skipDepth === 0) capture = 'h1';
            } else {
                emit('\n\n');
                if (capture === 'h1') capture = null;
            }
        } else if (name === 'pre') {
            pre = tag.closing ? Math.max(0, pre - 1) : pre + 1;
            emit(tag.closing ? '\n```\n\n' : '\n\n```\n');
        } else if (name === 'li') {
            if (!tag.closing) emit('\n- ');
        } else if (name === 'br') emit('\n');
        else if (name === 'hr') emit('\n\n');
        else if (name === 'tr') emit('\n');
        else if (name === 'td' || name === 'th') {
            if (tag.closing) emit(' | ');
        } else if (name === 'code' && !pre) emit('`');
        else if (BLOCK.has(name)) emit('\n\n');
        else if (name === 'dt' || name === 'dd') emit('\n');
    }

    // Tidy: trim lines outside code fences, collapse runs of blank lines.
    const lines = out.join('').split('\n');
    const tidy: string[] = [];
    let fenced = false;
    for (const line of lines) {
        if (line.trim() === '```') {
            fenced = !fenced;
            tidy.push('```');
        } else if (fenced) tidy.push(line.replace(/\s+$/, ''));
        else tidy.push(line.replace(/\s+/g, ' ').trim());
    }
    const text = tidy.join('\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]*\|[ \t]*$/gm, '').trim();
    return { title: (title || h1).replace(/\s+/g, ' ').trim().slice(0, 200), text, links };
}
