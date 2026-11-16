/**
 * What an artifact can be previewed as. The API stores bounded text (reports, logs, coverage); a few artifacts are images
 * by name. Every viewer has a byte ceiling so one large file never locks the page.
 */

export type ArtifactPreviewKind = 'text' | 'log' | 'json' | 'image' | 'binary' | 'unsupported';

export type ArtifactInput = { name: string; kind?: string | null; bytes?: number | null };

export const TEXT_PREVIEW_BYTES = 512 * 1024;
export const IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024;

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
const LOG_EXTENSION = /\.(log|out|err|txt)$/i;
const JSON_EXTENSION = /\.json$/i;

export function artifactPreviewKind(input: ArtifactInput): ArtifactPreviewKind {
    const name = input.name.trim().toLowerCase();
    const kind = (input.kind ?? '').trim().toLowerCase();
    if (IMAGE_EXTENSION.test(name)) return 'image';
    if (kind === 'log' || LOG_EXTENSION.test(name)) return 'log';
    if (kind === 'coverage' || JSON_EXTENSION.test(name)) return 'json';
    if (kind === 'test_report' || kind === 'other' || name) return 'text';
    return 'unsupported';
}

export function artifactPreviewLimit(kind: ArtifactPreviewKind): number | null {
    if (kind === 'image') return IMAGE_PREVIEW_BYTES;
    if (kind === 'text' || kind === 'log' || kind === 'json') return TEXT_PREVIEW_BYTES;
    return null;
}

/** The MIME to hand the browser for a preview; the API serves attachments as text, images need their own type. */
export function artifactPreviewMime(kind: ArtifactPreviewKind, name: string): string {
    if (kind === 'image') {
        const extension = name.toLowerCase().split('.').pop() ?? '';
        if (extension === 'svg') return 'image/svg+xml';
        if (extension === 'png') return 'image/png';
        if (extension === 'gif') return 'image/gif';
        if (extension === 'webp') return 'image/webp';
        if (extension === 'avif') return 'image/avif';
        return 'image/jpeg';
    }
    if (kind === 'json') return 'application/json;charset=utf-8';
    return 'text/plain;charset=utf-8';
}

/** Why a preview is not offered, or null when it is. An unknown byte count is allowed: the fetch still has a ceiling. */
export function previewGuard(input: ArtifactInput): { kind: ArtifactPreviewKind; limit: number | null; blocked: 'binary' | 'too-large' | 'unsupported' | null } {
    const kind = artifactPreviewKind(input);
    const limit = artifactPreviewLimit(kind);
    if (kind === 'binary' || kind === 'unsupported') return { kind, limit, blocked: 'unsupported' };
    if (limit !== null && typeof input.bytes === 'number' && input.bytes > limit) return { kind, limit, blocked: 'too-large' };
    return { kind, limit, blocked: null };
}

export function formatArtifactBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Only the first `limit` characters are handed to the text viewer; the rest is reported, not rendered. */
export function truncatePreview(text: string, limit = TEXT_PREVIEW_BYTES): { text: string; truncated: boolean } {
    if (text.length <= limit) return { text, truncated: false };
    return { text: text.slice(0, limit), truncated: true };
}
