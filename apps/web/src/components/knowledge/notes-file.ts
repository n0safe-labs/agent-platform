/** Markdown files in and out of Project notes. Pure except {@link downloadMarkdown}. */

/** Matches the server's cap on what one write may add (`MAX_NOTE_BODY`). */
export const NOTE_FILE_MAX = 20_000;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** The note text without a leading `---` frontmatter block. */
export function noteBody(text: string): string {
    return text.replace(FRONTMATTER, '');
}

/** The title a Markdown file carries: its frontmatter `title`, else its filename without the extension. */
export function noteTitle(fileName: string, text: string): string {
    const fromFile = fileName.replace(/\.[^.]+$/, '').trim();
    const fromHeader = FRONTMATTER.exec(text)?.[1]?.match(/^title:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
    return (fromHeader || fromFile || 'Untitled').slice(0, 120);
}

/** `Title` → `title.md`, safe on any filesystem. */
export function markdownFileName(title: string): string {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return `${slug || 'note'}.md`;
}

/** Hand the note to the browser as a `.md` download, with a frontmatter title so importing it back keeps the name. */
export function downloadMarkdown(title: string, body: string): void {
    const text = body.startsWith('---\n') || body.startsWith('---\r\n') ? body : `---\ntitle: ${title.replace(/\s+/g, ' ')}\n---\n\n${body.trim()}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = markdownFileName(title);
    link.click();
    URL.revokeObjectURL(url);
}
