/** Bounds and names for job artifacts: bounded text reports stored as files, never trusted as paths. */

export const MAX_ARTIFACT_BYTES = 256 * 1024;
export const MAX_ARTIFACT_TOTAL_BYTES = 4 * 1024 * 1024;
export const MAX_ARTIFACTS_PER_JOB = 24;
export const MAX_ARTIFACT_NAME_LENGTH = 80;

export const ARTIFACT_KINDS = ['test_report', 'log', 'coverage', 'other'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A logical artifact name, safe as a filename and as a URL segment. */
export function normalizeArtifactName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const name = raw.trim();
    if (!name || name.length > MAX_ARTIFACT_NAME_LENGTH) return null;
    if (name === '.' || name === '..' || !SAFE_NAME.test(name)) return null;
    return name;
}

export function normalizeArtifactKind(raw: unknown): ArtifactKind {
    return typeof raw === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(raw) ? (raw as ArtifactKind) : 'other';
}

/** Cut text at the byte budget without splitting a UTF-8 character. */
export function boundArtifact(content: string, maxBytes = MAX_ARTIFACT_BYTES): { text: string; bytes: number; truncated: boolean } {
    const bytes = Buffer.from(content, 'utf8');
    if (bytes.length <= maxBytes) return { text: content, bytes: bytes.length, truncated: false };

    let text = bytes.subarray(0, maxBytes).toString('utf8');
    while (Buffer.byteLength(text, 'utf8') > maxBytes) text = text.slice(0, -1);
    return { text, bytes: Buffer.byteLength(text, 'utf8'), truncated: true };
}

export interface ArtifactRecord {
    name: string;
    kind: ArtifactKind;
    bytes: number;
    truncated: boolean;
    createdAt: string;
}
