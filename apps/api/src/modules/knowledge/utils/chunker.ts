/**
 * Splits a page into chunks a lexical search can score: by headings, then paragraphs, ~900 characters each with a short
 * overlap, and the heading trail kept in the title so a chunk about "Rollback" still says which runbook it came from.
 */
export const CHUNK_SIZE = 900;
export const CHUNK_OVERLAP = 120;
export const MAX_CHUNKS_PER_DOC = 300;
export const MAX_DOC_CHARS = 200_000;

export interface Chunk {
    ord: number;
    title: string;
    text: string;
}

interface Section {
    trail: string[];
    lines: string[];
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** Sections of a markdown document, each with the headings above it. Headings inside code fences are code. */
function sections(body: string): Section[] {
    const out: Section[] = [];
    let trail: Array<{ level: number; text: string }> = [];
    let current: Section = { trail: [], lines: [] };
    let fenced = false;
    const flush = () => {
        if (current.lines.some((line) => line.trim())) out.push(current);
    };
    for (const line of body.split('\n')) {
        if (FENCE.test(line)) fenced = !fenced;
        const match = fenced ? null : HEADING.exec(line);
        if (match) {
            flush();
            const level = match[1].length;
            trail = trail.filter((entry) => entry.level < level);
            trail.push({ level, text: match[2].trim() });
            current = { trail: trail.map((entry) => entry.text), lines: [] };
        } else {
            current.lines.push(line);
        }
    }
    flush();
    return out;
}

/** Cuts a long paragraph at sentence ends or spaces, never mid-word unless a "word" is longer than the limit. */
function splitLong(paragraph: string, size: number): string[] {
    const parts: string[] = [];
    let rest = paragraph.trim();
    while (rest.length > size) {
        const window = rest.slice(0, size);
        let cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('\n'), window.lastIndexOf('? '), window.lastIndexOf('! '));
        if (cut < size * 0.5) cut = window.lastIndexOf(' ');
        if (cut < size * 0.3) cut = size - 1;
        parts.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1).trim();
    }
    if (rest) parts.push(rest);
    return parts.filter(Boolean);
}

/** The last `overlap` characters of a chunk, starting at a word boundary. */
function tail(text: string, overlap: number): string {
    if (overlap <= 0 || text.length <= overlap) return '';
    const piece = text.slice(text.length - overlap);
    const space = piece.indexOf(' ');
    return (space >= 0 ? piece.slice(space + 1) : piece).trim();
}

export interface ChunkOptions {
    size?: number;
    overlap?: number;
    maxChunks?: number;
    maxChars?: number;
}

export function chunkDocument(title: string, body: string, options: ChunkOptions = {}): Chunk[] {
    const size = options.size ?? CHUNK_SIZE;
    const overlap = Math.min(options.overlap ?? CHUNK_OVERLAP, Math.floor(size / 2));
    const maxChunks = options.maxChunks ?? MAX_CHUNKS_PER_DOC;
    const text = body.replace(/\r\n?/g, '\n').slice(0, options.maxChars ?? MAX_DOC_CHARS);
    const chunks: Chunk[] = [];

    for (const section of sections(text)) {
        const chunkTitle = [title, ...section.trail].filter(Boolean).join(' › ');
        const paragraphs: string[] = [];
        let block: string[] = [];
        let fenced = false;
        const endBlock = () => {
            if (block.length) paragraphs.push(block.join('\n').trim());
            block = [];
        };
        for (const line of section.lines) {
            if (FENCE.test(line)) fenced = !fenced;
            // A blank line ends a paragraph, except inside a code block, which stays together while it fits.
            if (!fenced && !line.trim()) endBlock();
            else block.push(line);
        }
        endBlock();

        let buffer = '';
        let carried = false;
        const emit = () => {
            const value = buffer.trim();
            // A buffer holding only the overlap of the previous chunk says nothing new.
            if (value && !(carried && value.length <= overlap)) chunks.push({ ord: chunks.length, title: chunkTitle, text: value });
            buffer = tail(value, overlap);
            carried = true;
        };
        for (const paragraph of paragraphs) {
            for (const piece of splitLong(paragraph, size)) {
                if (buffer && buffer.length + piece.length + 2 > size) emit();
                buffer = buffer ? `${buffer}\n\n${piece}` : piece;
                if (chunks.length >= maxChunks) return chunks.slice(0, maxChunks);
            }
        }
        const last = buffer.trim();
        if (last && !(carried && last.length <= overlap)) chunks.push({ ord: chunks.length, title: chunkTitle, text: last });
        if (chunks.length >= maxChunks) return chunks.slice(0, maxChunks);
    }
    return chunks;
}
