/** Local artifact edits, line diffs and bundles. Edits stay in this browser until the person inserts them into chat. */

import type { Artifact, ArtifactKind } from './artifacts';
import { langLabel } from './markdown';

const PREFIX = 'ap-artifact-edit:';

/** One edit is bounded so a huge artifact cannot fill the storage quota. */
export const MAX_OVERRIDE_CHARS = 512_000;

const storage = (): Storage | null => (typeof window === 'undefined' ? null : window.localStorage);

export const artifactOverrideKey = (id: string): string => `${PREFIX}${id}`;

/** The saved local edit of an artifact, or null when the artifact is unchanged. */
export function readArtifactOverride(id: string): string | null {
    const store = storage();
    if (!store || !id) return null;
    try {
        return store.getItem(artifactOverrideKey(id));
    } catch {
        return null;
    }
}

/** Saves a local edit. False when storage is blocked or the text is too large. */
export function writeArtifactOverride(id: string, text: string): boolean {
    const store = storage();
    if (!store || !id || text.length > MAX_OVERRIDE_CHARS) return false;
    try {
        store.setItem(artifactOverrideKey(id), text);
        return true;
    } catch {
        return false;
    }
}

export function clearArtifactOverride(id: string): void {
    const store = storage();
    if (!store || !id) return;
    try {
        store.removeItem(artifactOverrideKey(id));
    } catch {
        /* storage blocked */
    }
}

/** The artifact with its local edit applied, and whether an edit exists. */
export function withLocalEdit(artifact: Artifact): { artifact: Artifact; edited: boolean } {
    const text = readArtifactOverride(artifact.id);
    return text === null ? { artifact, edited: false } : { artifact: { ...artifact, text }, edited: true };
}

/** The artifacts after applying every saved local edit. */
export function applyLocalEdits(artifacts: readonly Artifact[]): Artifact[] {
    return artifacts.map((artifact) => withLocalEdit(artifact).artifact);
}

export type DiffLineType = 'same' | 'add' | 'remove';

export interface DiffLine {
    type: DiffLineType;
    text: string;
}

export interface DiffStats {
    added: number;
    removed: number;
}

const splitLines = (text: string): string[] => (text === '' ? [] : text.replace(/\r\n?/g, '\n').split('\n'));

/**
 * A line diff of the original against the edit. Long inputs fall back to "all removed, all added"
 * instead of the quadratic table.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
    const a = splitLines(before);
    const b = splitLines(after);
    const removeAll = a.map((text): DiffLine => ({ type: 'remove', text }));
    const addAll = b.map((text): DiffLine => ({ type: 'add', text }));
    if (a.length * b.length > 1_000_000) return [...removeAll, ...addAll];

    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            table[i * width + j] = a[i] === b[j] ? (table[(i + 1) * width + j + 1] ?? 0) + 1 : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
        }
    }

    const lines: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            lines.push({ type: 'same', text: a[i]! });
            i++;
            j++;
        } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
            lines.push({ type: 'remove', text: a[i]! });
            i++;
        } else {
            lines.push({ type: 'add', text: b[j]! });
            j++;
        }
    }
    for (; i < a.length; i++) lines.push({ type: 'remove', text: a[i]! });
    for (; j < b.length; j++) lines.push({ type: 'add', text: b[j]! });
    return lines;
}

export function diffStats(lines: readonly DiffLine[]): DiffStats {
    return lines.reduce<DiffStats>((stats, line) => {
        if (line.type === 'add') stats.added++;
        else if (line.type === 'remove') stats.removed++;
        return stats;
    }, { added: 0, removed: 0 });
}

const KIND_LABEL: Record<ArtifactKind, string> = { html: 'HTML', markdown: 'Documents', code: 'Code' };

export interface ArtifactGroup {
    key: string;
    label: string;
    artifacts: Artifact[];
}

/** Artifacts grouped by kind, then language, keeping the conversation's order inside a group. */
export function groupArtifacts(artifacts: readonly Artifact[]): ArtifactGroup[] {
    const groups = new Map<string, ArtifactGroup>();
    for (const artifact of artifacts) {
        const lang = langLabel(artifact.lang);
        const key = `${artifact.kind}:${lang}`;
        const group = groups.get(key);
        if (group) group.artifacts.push(artifact);
        else groups.set(key, { key, label: `${KIND_LABEL[artifact.kind]} · ${lang}`, artifacts: [artifact] });
    }
    return [...groups.values()];
}

/** Artifacts whose title, language or text contains the query (case-insensitive). */
export function filterArtifacts(artifacts: readonly Artifact[], query: string): Artifact[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [...artifacts];
    return artifacts.filter((artifact) => `${artifact.title}\n${artifact.lang}\n${artifact.text}`.toLowerCase().includes(needle));
}

/** A fence long enough for the content, so backticks inside the artifact cannot end the block early. */
function fenceFor(text: string): string {
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    return '`'.repeat(Math.max(3, longest + 1));
}

/** One markdown file with every artifact, for "download all". */
export function artifactBundle(artifacts: readonly Artifact[], title = 'Artifacts'): string {
    const parts = [`# ${title}`, '', `${artifacts.length} artifact${artifacts.length === 1 ? '' : 's'} exported from the conversation.`];
    for (const artifact of artifacts) {
        const fence = fenceFor(artifact.text);
        parts.push('', `## ${artifact.title}`, '', `_${langLabel(artifact.lang)} · ${artifact.kind}_`, '', `${fence}${artifact.lang.trim().toLowerCase()}`, artifact.text, fence);
    }
    return `${parts.join('\n')}\n`;
}
