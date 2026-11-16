/**
 * Line annotations on a job's file diffs: a person selects a range in a patch, leaves a comment, and resolves it later.
 * Stored in this browser per job, like the session notes; nothing new is stored on the server.
 */

export type DiffAnnotation = {
    id: string;
    file: string;
    /** 1-based patch line numbers, inclusive. */
    startLine: number;
    endLine: number;
    text: string;
    createdAt: string;
    resolved: boolean;
};

export type AnnotationStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const diffAnnotationKey = (jobId: string) => `job-diff-annotations:${jobId}`;
const MAX_ANNOTATIONS = 500;
const MAX_TEXT = 2000;
const MAX_LINE = 1_000_000;

const defaultStorage = (): AnnotationStorage | null => {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
};

/** A selection is always ascending and inside the patch; reversed clicks and out-of-range lines are narrowed, not rejected. */
export function normalizeLineRange(start: unknown, end: unknown, lineCount?: number): { startLine: number; endLine: number } | null {
    const one = typeof start === 'number' && Number.isFinite(start) ? Math.trunc(start) : NaN;
    const two = typeof end === 'number' && Number.isFinite(end) ? Math.trunc(end) : NaN;
    if (!Number.isFinite(one) || !Number.isFinite(two)) return null;
    const max = lineCount && lineCount > 0 ? Math.min(MAX_LINE, lineCount) : MAX_LINE;
    const low = Math.min(one, two);
    const high = Math.max(one, two);
    if (high < 1) return null;
    return { startLine: Math.min(max, Math.max(1, low)), endLine: Math.min(max, Math.max(1, high)) };
}

const normalize = (value: unknown): DiffAnnotation | null => {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = typeof entry.id === 'string' && entry.id ? entry.id.slice(0, 100) : null;
    const file = typeof entry.file === 'string' ? entry.file.slice(0, 500) : '';
    const text = typeof entry.text === 'string' ? entry.text.trim().slice(0, MAX_TEXT) : '';
    const createdAt = typeof entry.createdAt === 'string' && Number.isFinite(Date.parse(entry.createdAt)) ? entry.createdAt : null;
    const range = normalizeLineRange(entry.startLine, entry.endLine);
    if (!id || !file || !text || !createdAt || !range) return null;
    return { id, file, ...range, text, createdAt, resolved: entry.resolved === true };
};

export function readDiffAnnotations(jobId: string, storage: AnnotationStorage | null = defaultStorage()): DiffAnnotation[] {
    if (!storage) return [];
    try {
        const parsed: unknown = JSON.parse(storage.getItem(diffAnnotationKey(jobId)) ?? '[]');
        if (!Array.isArray(parsed)) return [];
        return parsed.map(normalize).filter((entry): entry is DiffAnnotation => entry !== null).slice(0, MAX_ANNOTATIONS);
    } catch {
        return [];
    }
}

export function writeDiffAnnotations(jobId: string, annotations: readonly DiffAnnotation[], storage: AnnotationStorage | null = defaultStorage()): DiffAnnotation[] {
    const list = annotations.slice(0, MAX_ANNOTATIONS);
    try {
        storage?.setItem(diffAnnotationKey(jobId), JSON.stringify(list));
    } catch {
        // The comment stays on screen for this visit; only remembering it failed.
    }
    return list;
}

export type AddDiffAnnotationInput = { file: string; startLine: number; endLine: number; text: string };

/** Adds a comment for a range. A blank text or an empty file name leaves the list unchanged. */
export function addDiffAnnotation(
    jobId: string,
    input: AddDiffAnnotationInput,
    options: { storage?: AnnotationStorage | null; id?: string; createdAt?: string; lineCount?: number } = {},
): DiffAnnotation[] {
    const storage = options.storage === undefined ? defaultStorage() : options.storage;
    const text = input.text.trim().slice(0, MAX_TEXT);
    const file = input.file.trim().slice(0, 500);
    const range = normalizeLineRange(input.startLine, input.endLine, options.lineCount);
    if (!text || !file || !range) return readDiffAnnotations(jobId, storage);
    const annotation: DiffAnnotation = {
        id: options.id ?? newDiffAnnotationId(),
        file,
        ...range,
        text,
        createdAt: options.createdAt ?? new Date().toISOString(),
        resolved: false,
    };
    return writeDiffAnnotations(jobId, [annotation, ...readDiffAnnotations(jobId, storage)], storage);
}

export function resolveDiffAnnotation(jobId: string, id: string, resolved = true, storage: AnnotationStorage | null = defaultStorage()): DiffAnnotation[] {
    return writeDiffAnnotations(
        jobId,
        readDiffAnnotations(jobId, storage).map((entry) => (entry.id === id ? { ...entry, resolved } : entry)),
        storage,
    );
}

export function deleteDiffAnnotation(jobId: string, id: string, storage: AnnotationStorage | null = defaultStorage()): DiffAnnotation[] {
    return writeDiffAnnotations(jobId, readDiffAnnotations(jobId, storage).filter((entry) => entry.id !== id), storage);
}

/** One file's comments, open ones first, then by line. */
export const annotationsForFile = (annotations: readonly DiffAnnotation[], file: string): DiffAnnotation[] =>
    annotations.filter((entry) => entry.file === file).sort((left, right) => Number(left.resolved) - Number(right.resolved) || left.startLine - right.startLine);

/** Line numbers covered by the comments, for tinting the patch rows. Resolved comments no longer tint. */
export function commentedLines(annotations: readonly DiffAnnotation[]): Set<number> {
    const lines = new Set<number>();
    for (const annotation of annotations) {
        if (annotation.resolved) continue;
        for (let line = annotation.startLine; line <= annotation.endLine; line += 1) lines.add(line);
    }
    return lines;
}

export function newDiffAnnotationId(): string {
    const uuid = globalThis.crypto?.randomUUID?.();
    return uuid ?? `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
