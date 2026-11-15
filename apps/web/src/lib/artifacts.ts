/** Artifacts the assistant writes: fenced code and documents in its replies, held with the conversation. */

import { langLabel, parseMarkdown, type Block } from './markdown';

export type ArtifactKind = 'html' | 'markdown' | 'code';

export interface Artifact {
    /** `<messageId>:<index>`: stable while the message text does not change. */
    id: string;
    messageId: string;
    title: string;
    lang: string;
    text: string;
    kind: ArtifactKind;
}

const MARKDOWN_LANGS = new Set(['md', 'markdown', 'mdx']);
const HTML_LANGS = new Set(['html', 'htm']);

export function artifactKind(lang: string): ArtifactKind {
    const value = lang.trim().toLowerCase();
    if (HTML_LANGS.has(value)) return 'html';
    if (MARKDOWN_LANGS.has(value)) return 'markdown';
    return 'code';
}

const inlineText = (block: Extract<Block, { type: 'heading' }>): string => block.inlines.map((part) => part.text).join('').trim();

/** The code and document blocks of one assistant message, titled by the heading just above them. */
export function artifactsFromMessage(messageId: string, content: string): Artifact[] {
    const blocks = parseMarkdown(content);
    const found: Artifact[] = [];
    let heading = '';
    for (const block of blocks) {
        if (block.type === 'heading') {
            heading = inlineText(block);
            continue;
        }
        if (block.type !== 'code') continue;
        const index = found.length;
        found.push({
            id: `${messageId}:${index}`,
            messageId,
            title: heading || `${langLabel(block.lang)} snippet ${index + 1}`,
            lang: block.lang,
            text: block.text,
            kind: artifactKind(block.lang),
        });
        heading = '';
    }
    return found;
}

/** Every artifact of a conversation, in message order. */
export function artifactsFromMessages(messages: ReadonlyArray<{ id: string; role: string; content: string }>): Artifact[] {
    return messages.filter((message) => message.role === 'assistant').flatMap((message) => artifactsFromMessage(message.id, message.content));
}

const EXTENSIONS: Record<string, string> = {
    ts: 'ts',
    typescript: 'ts',
    tsx: 'tsx',
    js: 'js',
    javascript: 'js',
    jsx: 'jsx',
    json: 'json',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    md: 'md',
    markdown: 'md',
    py: 'py',
    python: 'py',
    sh: 'sh',
    bash: 'sh',
    yml: 'yml',
    yaml: 'yaml',
    sql: 'sql',
    go: 'go',
    rs: 'rs',
    java: 'java',
    rb: 'rb',
    php: 'php',
    xml: 'xml',
    svg: 'svg',
    diff: 'diff',
    text: 'txt',
};

/** A safe download name for an artifact: title and the language's extension. */
export function artifactFilename(artifact: Artifact): string {
    const base = artifact.title.replace(/[^\w.\- ]+/g, '-').replace(/\s+/g, '-').replace(/^[.\- ]+|[.\- ]+$/g, '').trim() || 'artifact';
    const extension = EXTENSIONS[artifact.lang.trim().toLowerCase()] ?? 'txt';
    return /\.\w+$/.test(base) ? base : `${base}.${extension}`;
}

/** The MIME type used when saving or previewing an artifact. */
export function artifactMime(artifact: Artifact): string {
    if (artifact.kind === 'html') return 'text/html;charset=utf-8';
    if (artifact.kind === 'markdown') return 'text/markdown;charset=utf-8';
    return 'text/plain;charset=utf-8';
}
