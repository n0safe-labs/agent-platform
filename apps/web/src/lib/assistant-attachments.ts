/** Files added to a prompt: what may be attached, and the text they become. Pure: no React, no network. */

export const MAX_ATTACHMENTS = 5;
export const MAX_TEXT_BYTES = 400_000;
export const MAX_IMAGE_BYTES = 1_000_000;
export const MAX_ATTACHMENT_CHARS = 40_000;

export interface AttachmentFile {
    name: string;
    type: string;
    size: number;
}

export interface Attachment extends AttachmentFile {
    /** Text files only: what was read, already clipped to MAX_ATTACHMENT_CHARS. */
    text: string | null;
}

export type AttachmentKind = 'text' | 'image';
export type AttachmentCheck = { ok: true; kind: AttachmentKind } | { ok: false; reason: string };

const TEXT_EXTENSIONS = /\.(md|markdown|txt|ts|tsx|js|jsx|mjs|cjs|json|css|scss|html|htm|yml|yaml|py|sh|sql|go|rs|java|rb|php|xml|svg|diff|patch|csv|toml|ini)$/i;

/** Markdown and code are text even when the browser gives them an empty or odd MIME type. */
export function isTextFile(file: AttachmentFile): boolean {
    return file.type.startsWith('text/') || file.type === 'application/json' || TEXT_EXTENSIONS.test(file.name);
}

/** Why one file cannot be attached, in words the person can act on; null when it can. */
export function validateAttachment(file: AttachmentFile, count: number): AttachmentCheck {
    if (count >= MAX_ATTACHMENTS) return { ok: false, reason: `You can attach up to ${MAX_ATTACHMENTS} files.` };
    if (file.size <= 0) return { ok: false, reason: `${file.name} is empty.` };
    if (isTextFile(file)) {
        if (file.size > MAX_TEXT_BYTES) return { ok: false, reason: `${file.name} is too large (${formatBytes(MAX_TEXT_BYTES)} maximum for text).` };
        return { ok: true, kind: 'text' };
    }
    if (file.type.startsWith('image/')) {
        if (file.size > MAX_IMAGE_BYTES) return { ok: false, reason: `${file.name} is too large (${formatBytes(MAX_IMAGE_BYTES)} maximum for images).` };
        return { ok: true, kind: 'image' };
    }
    return { ok: false, reason: `${file.name} is not text, markdown or an image.` };
}

/** A file name with its text clipped: what the person sees in a chip and what the prompt gets. */
export function toAttachment(file: AttachmentFile, text: string | null): Attachment {
    return { ...file, text: text === null ? null : text.slice(0, MAX_ATTACHMENT_CHARS) };
}

/** "12.4 KB", "2 MB": sizes in a chip. */
export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1000) return `${Math.round(bytes)} B`;
    if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(bytes < 10_000 ? 1 : 0)} KB`;
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

const languageOf = (name: string): string => name.split('.').pop()?.toLowerCase() ?? '';

/** One attachment as prompt text: a fenced block for text, a descriptive line for an image. */
export function describeAttachment(attachment: Attachment): string {
    if (attachment.text === null) return `Image: ${attachment.name} (${attachment.type || 'image'}, ${formatBytes(attachment.size)})`;
    return `File: ${attachment.name}\n\n\`\`\`${languageOf(attachment.name)}\n${attachment.text}\n\`\`\``;
}

/** The block appended to the message; empty when nothing is attached. */
export function attachmentContext(attachments: ReadonlyArray<Attachment>): string {
    if (!attachments.length) return '';
    return `\n\nAttached files:\n\n${attachments.map(describeAttachment).join('\n\n')}`;
}
