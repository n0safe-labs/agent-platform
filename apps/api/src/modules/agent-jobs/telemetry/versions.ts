/**
 * Prompt / harness / model version tags. Tags live on span attributes so they travel with JSON and OTLP exports.
 */

import { setSpanAttribute, type Span } from './span';

export interface VersionTags {
    prompt?: string;
    harness?: string;
    model?: string;
}

export type VersionTagKey = keyof VersionTags;

export const VERSION_TAG_KEYS: readonly VersionTagKey[] = ['prompt', 'harness', 'model'];

export const VERSION_ATTRIBUTE_KEYS: Record<VersionTagKey, string> = {
    prompt: 'prompt.version',
    harness: 'harness.version',
    model: 'model.version',
};

export interface VersionDiff {
    a: VersionTags;
    b: VersionTags;
    changed: VersionTagKey[];
    added: VersionTagKey[];
    removed: VersionTagKey[];
    same: boolean;
}

export const normalizeVersionTags = (tags?: VersionTags | null): VersionTags => {
    const result: VersionTags = {};
    if (tags === undefined || tags === null) return result;
    for (const key of VERSION_TAG_KEYS) {
        const value = tags[key];
        if (value === undefined) continue;
        if (typeof value !== 'string') throw new TypeError(`version tag "${key}" must be a string`);
        const trimmed = value.trim();
        if (trimmed !== '') result[key] = trimmed;
    }
    return result;
};

/** Writes normalized tags onto a span in place and returns the same span. */
export const applyVersionTags = (span: Span, tags?: VersionTags | null): Span => {
    const normalized = normalizeVersionTags(tags);
    for (const key of VERSION_TAG_KEYS) {
        const value = normalized[key];
        if (value !== undefined) setSpanAttribute(span, VERSION_ATTRIBUTE_KEYS[key], value);
    }
    return span;
};

export const extractVersionTags = (span: Span): VersionTags => {
    const result: VersionTags = {};
    for (const key of VERSION_TAG_KEYS) {
        const value = span.attributes[VERSION_ATTRIBUTE_KEYS[key]];
        if (typeof value === 'string' && value.trim() !== '') result[key] = value;
    }
    return result;
};

export const diffVersionTags = (a?: VersionTags | null, b?: VersionTags | null): VersionDiff => {
    const left = normalizeVersionTags(a);
    const right = normalizeVersionTags(b);
    const changed: VersionTagKey[] = [];
    const added: VersionTagKey[] = [];
    const removed: VersionTagKey[] = [];
    for (const key of VERSION_TAG_KEYS) {
        const before = left[key];
        const after = right[key];
        if (before !== undefined && after !== undefined) {
            if (before !== after) changed.push(key);
        } else if (before === undefined && after !== undefined) {
            added.push(key);
        } else if (before !== undefined && after === undefined) {
            removed.push(key);
        }
    }
    return { a: left, b: right, changed, added, removed, same: changed.length + added.length + removed.length === 0 };
};
