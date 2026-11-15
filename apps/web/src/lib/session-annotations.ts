/**
 * Session annotations: bookmarks and notes a person keeps on a job transcript. They live in localStorage, per job,
 * so nothing new is stored on the server. Every helper degrades to an empty list when storage is unavailable.
 */

export type AnnotationTarget = { domId: string; label: string };

export type Annotation = {
    id: string;
    text: string;
    createdAt: string;
    target?: AnnotationTarget;
};

export type AnnotationStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const annotationKey = (jobId: string) => `job-annotations:${jobId}`;

const MAX_ANNOTATIONS = 500;
const MAX_TEXT = 4000;

const defaultStorage = (): AnnotationStorage | null => {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
};

const normalize = (value: unknown): Annotation | null => {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = typeof entry.id === 'string' && entry.id ? entry.id.slice(0, 100) : null;
    const text = typeof entry.text === 'string' ? entry.text.trim().slice(0, MAX_TEXT) : '';
    const createdAt = typeof entry.createdAt === 'string' && Number.isFinite(Date.parse(entry.createdAt)) ? entry.createdAt : null;
    if (!id || !text || !createdAt) return null;
    const target = entry.target as Record<string, unknown> | null | undefined;
    const domId = target && typeof target.domId === 'string' && target.domId ? target.domId.slice(0, 200) : '';
    const label = target && typeof target.label === 'string' && target.label ? target.label.slice(0, 200) : '';
    return { id, text, createdAt, ...(domId && label ? { target: { domId, label } } : {}) };
};

/** Every valid annotation of one job, newest first. A corrupt or unreadable store reads as empty. */
export function readAnnotations(jobId: string, storage: AnnotationStorage | null = defaultStorage()): Annotation[] {
    if (!storage) return [];
    try {
        const raw = storage.getItem(annotationKey(jobId));
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.map(normalize).filter((entry): entry is Annotation => entry !== null).slice(0, MAX_ANNOTATIONS);
    } catch {
        return [];
    }
}

/** Replaces one job's list. A storage that refuses the write (quota, private mode) is not an error for the page. */
export function writeAnnotations(jobId: string, annotations: readonly Annotation[], storage: AnnotationStorage | null = defaultStorage()): Annotation[] {
    const list = annotations.slice(0, MAX_ANNOTATIONS);
    try {
        storage?.setItem(annotationKey(jobId), JSON.stringify(list));
    } catch {
        // The note is still on screen for this visit; only remembering it failed.
    }
    return list;
}

export type AddAnnotationInput = { text: string; target?: AnnotationTarget };

/** Adds one note at the top. Returns the new list, unchanged when the text is blank. */
export function addAnnotation(
    jobId: string,
    input: AddAnnotationInput,
    options: { storage?: AnnotationStorage | null; id?: string; createdAt?: string } = {},
): Annotation[] {
    const text = input.text.trim().slice(0, MAX_TEXT);
    const storage = options.storage === undefined ? defaultStorage() : options.storage;
    if (!text) return readAnnotations(jobId, storage);
    const annotation: Annotation = {
        id: options.id ?? newAnnotationId(),
        text,
        createdAt: options.createdAt ?? new Date().toISOString(),
        ...(input.target ? { target: input.target } : {}),
    };
    return writeAnnotations(jobId, [annotation, ...readAnnotations(jobId, storage)], storage);
}

/** Edits a note in place; a blank text leaves the list untouched. */
export function editAnnotation(jobId: string, id: string, text: string, storage: AnnotationStorage | null = defaultStorage()): Annotation[] {
    const next = text.trim().slice(0, MAX_TEXT);
    if (!next) return readAnnotations(jobId, storage);
    return writeAnnotations(
        jobId,
        readAnnotations(jobId, storage).map((entry) => (entry.id === id ? { ...entry, text: next } : entry)),
        storage,
    );
}

export function deleteAnnotation(jobId: string, id: string, storage: AnnotationStorage | null = defaultStorage()): Annotation[] {
    return writeAnnotations(jobId, readAnnotations(jobId, storage).filter((entry) => entry.id !== id), storage);
}

export function newAnnotationId(): string {
    const uuid = globalThis.crypto?.randomUUID?.();
    return uuid ?? `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
