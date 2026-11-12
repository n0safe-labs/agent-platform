/**
 * Atlassian Document Format (ADF): the JSON Jira Cloud uses for descriptions and comments. Two pure conversions:
 *  - `markdownToAdf`: what the platform writes (status comments, issue bodies) into something Jira renders;
 *  - `adfToText`: what people write, as plain text the trigger logic can read, with mentions of the bot turned into
 *    the bot's handle so "@atlas fix this" works the same on every platform.
 */

export interface AdfNode {
    type: string;
    text?: string;
    attrs?: Record<string, unknown>;
    marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
    content?: AdfNode[];
}

export interface AdfDoc {
    version: 1;
    type: 'doc';
    content: AdfNode[];
}

// ------------------------------------------------------------------------------------------ markdown -> ADF

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>)\]]+|_[^_\n]+_)/g;

const text = (value: string, marks?: AdfNode['marks']): AdfNode => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });

/** `**bold**`, `` `code` ``, `[label](url)`, bare urls and `_emphasis_` inside one line. */
export function inline(line: string): AdfNode[] {
    const out: AdfNode[] = [];
    let last = 0;
    for (const match of line.matchAll(INLINE)) {
        const token = match[0];
        const at = match.index ?? 0;
        if (at > last) out.push(text(line.slice(last, at)));
        if (token.startsWith('**')) out.push(text(token.slice(2, -2), [{ type: 'strong' }]));
        else if (token.startsWith('`')) out.push(text(token.slice(1, -1), [{ type: 'code' }]));
        else if (token.startsWith('[')) {
            const split = token.indexOf('](');
            out.push(text(token.slice(1, split), [{ type: 'link', attrs: { href: token.slice(split + 2, -1) } }]));
        } else if (token.startsWith('_')) out.push(text(token.slice(1, -1), [{ type: 'em' }]));
        else out.push(text(token, [{ type: 'link', attrs: { href: token } }]));
        last = at + token.length;
    }
    if (last < line.length) out.push(text(line.slice(last)));
    return out.length ? out : [];
}

const paragraph = (lines: string[]): AdfNode => {
    const content: AdfNode[] = [];
    lines.forEach((line, index) => {
        if (index > 0) content.push({ type: 'hardBreak' });
        content.push(...inline(line));
    });
    return { type: 'paragraph', content };
};

/**
 * A small, predictable subset of markdown: headings, bullet lists, block quotes, fenced code, paragraphs and the inline
 * forms above. HTML comments (the platform's idempotency markers) are dropped: the Jira gateway adds its own marker.
 */
export function markdownToAdf(markdown: string): AdfDoc {
    const lines = markdown.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n').split('\n');
    const content: AdfNode[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i += 1;
            continue;
        }
        const fence = /^```(\w*)\s*$/.exec(line);
        if (fence) {
            const code: string[] = [];
            i += 1;
            while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
            i += 1; // closing fence
            content.push({ type: 'codeBlock', ...(fence[1] ? { attrs: { language: fence[1] } } : {}), content: code.length ? [text(code.join('\n'))] : [] });
            continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
            content.push({ type: 'heading', attrs: { level: Math.min(heading[1].length, 6) }, content: inline(heading[2]) });
            i += 1;
            continue;
        }
        if (/^\s*[-*]\s+/.test(line)) {
            const items: AdfNode[] = [];
            while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
                items.push({ type: 'listItem', content: [{ type: 'paragraph', content: inline(lines[i].replace(/^\s*[-*]\s+/, '')) }] });
                i += 1;
            }
            content.push({ type: 'bulletList', content: items });
            continue;
        }
        if (/^>\s?/.test(line)) {
            const quoted: string[] = [];
            while (i < lines.length && /^>\s?/.test(lines[i])) quoted.push(lines[i++].replace(/^>\s?/, ''));
            content.push({ type: 'blockquote', content: [paragraph(quoted)] });
            continue;
        }
        const block: string[] = [];
        while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*[-*]\s+|>\s?)/.test(lines[i])) block.push(lines[i++]);
        content.push(paragraph(block));
    }
    // An empty document is invalid ADF.
    return { version: 1, type: 'doc', content: content.length ? content : [{ type: 'paragraph', content: [] }] };
}

/** A paragraph carrying an invisible-ish idempotency marker (monospace), so a retry finds and edits the same comment. */
export function markerParagraph(marker: string): AdfNode {
    return { type: 'paragraph', content: [text(markerToken(marker), [{ type: 'code' }])] };
}

/** `<!-- agent-platform:job:ID -->` -> `agent-platform:job:ID` (the part safe to show and to search for). */
export function markerToken(marker: string): string {
    return marker.replace(/^<!--\s*/, '').replace(/\s*-->$/, '').trim();
}

// ------------------------------------------------------------------------------------------ ADF -> text

export interface TextOptions {
    /** Jira account id of the bot: a mention of it is written as `botHandle`. */
    botAccountId?: string | null;
    /** What the core recognises as a mention of the bot, e.g. `@atlas`. */
    botHandle?: string | null;
}

/**
 * Plain text of an ADF document (or of a string body, where Jira writes mentions as `[~accountid:ID]`). Block nodes are
 * separated by newlines; the bot's mentions become its handle, other mentions become `@Name`.
 */
export function adfToText(body: unknown, options: TextOptions = {}): string {
    if (typeof body === 'string') {
        return body.replace(/\[~accountid:([^\]]+)\]/gi, (_all, id: string) => (options.botAccountId && id === options.botAccountId && options.botHandle ? options.botHandle : `@${id}`));
    }
    if (!body || typeof body !== 'object') return '';
    const out: string[] = [];
    const walk = (node: AdfNode): void => {
        switch (node.type) {
            case 'text':
                out.push(node.text ?? '');
                return;
            case 'hardBreak':
                out.push('\n');
                return;
            case 'mention': {
                const id = typeof node.attrs?.id === 'string' ? node.attrs.id : '';
                const label = typeof node.attrs?.text === 'string' ? node.attrs.text.replace(/^@/, '') : id;
                out.push(options.botAccountId && id === options.botAccountId && options.botHandle ? options.botHandle : `@${label}`);
                return;
            }
            case 'inlineCard':
            case 'blockCard': {
                const url = typeof node.attrs?.url === 'string' ? node.attrs.url : '';
                out.push(url);
                return;
            }
            case 'emoji':
                out.push(typeof node.attrs?.text === 'string' ? node.attrs.text : '');
                return;
            default:
                break;
        }
        const block = ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'bulletList', 'orderedList', 'panel', 'tableRow'].includes(node.type);
        for (const child of node.content ?? []) walk(child);
        if (block) out.push('\n');
    };
    walk(body as AdfNode);
    return out.join('').replace(/\n{3,}/g, '\n\n').trim();
}
