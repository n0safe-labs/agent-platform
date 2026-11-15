import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Artifact } from './artifacts';
import { applyLocalEdits, artifactBundle, artifactOverrideKey, clearArtifactOverride, diffStats, filterArtifacts, groupArtifacts, lineDiff, readArtifactOverride, withLocalEdit, writeArtifactOverride } from './artifact-workspace';

const stored = new Map<string, string>();

beforeEach(() => {
    stored.clear();
    Object.assign(globalThis, {
        window: {
            localStorage: {
                getItem: (key: string) => stored.get(key) ?? null,
                setItem: (key: string, value: string) => void stored.set(key, value),
                removeItem: (key: string) => void stored.delete(key),
            },
        },
    });
});

afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
});

const artifact = (id: string, text: string, overrides: Partial<Artifact> = {}): Artifact => ({ id, messageId: 'm1', title: id, lang: 'ts', text, kind: 'code', ...overrides });

describe('local overrides', () => {
    it('round-trips an edit by artifact id and clears it', () => {
        expect(writeArtifactOverride('m1:0', 'edited')).toBe(true);
        expect(stored.get(artifactOverrideKey('m1:0'))).toBe('edited');
        expect(readArtifactOverride('m1:0')).toBe('edited');
        expect(withLocalEdit(artifact('m1:0', 'original'))).toEqual({ artifact: artifact('m1:0', 'edited'), edited: true });
        clearArtifactOverride('m1:0');
        expect(readArtifactOverride('m1:0')).toBeNull();
        expect(withLocalEdit(artifact('m1:0', 'original')).edited).toBe(false);
    });

    it('keeps artifacts apart and applies every saved edit', () => {
        writeArtifactOverride('a', 'A2');
        writeArtifactOverride('b', 'B2');
        expect(applyLocalEdits([artifact('a', 'A'), artifact('b', 'B'), artifact('c', 'C')]).map((entry) => entry.text)).toEqual(['A2', 'B2', 'C']);
    });

    it('refuses oversized edits and survives blocked storage', () => {
        expect(writeArtifactOverride('big', 'x'.repeat(600_000))).toBe(false);
        expect(stored.has(artifactOverrideKey('big'))).toBe(false);
        delete (globalThis as { window?: unknown }).window;
        expect(readArtifactOverride('a')).toBeNull();
        expect(writeArtifactOverride('a', 'text')).toBe(false);
        clearArtifactOverride('a');
        expect(applyLocalEdits([artifact('a', 'A')])[0]?.text).toBe('A');
    });
});

describe('lineDiff', () => {
    it('keeps unchanged lines and marks the rest', () => {
        const lines = lineDiff('one\ntwo\nthree', 'one\nTWO\nthree\nfour');
        expect(lines.map((line) => `${line.type}:${line.text}`)).toEqual(['same:one', 'remove:two', 'add:TWO', 'same:three', 'add:four']);
        expect(diffStats(lines)).toEqual({ added: 2, removed: 1 });
    });

    it('handles empty sides and CRLF input', () => {
        expect(lineDiff('', 'a\r\nb').map((line) => line.type)).toEqual(['add', 'add']);
        expect(lineDiff('a', '').map((line) => line.type)).toEqual(['remove']);
        expect(lineDiff('', '')).toEqual([]);
        expect(diffStats(lineDiff('same', 'same'))).toEqual({ added: 0, removed: 0 });
    });

    it('reports a replacement as one remove and one add per line', () => {
        const stats = diffStats(lineDiff('a\nb\nc', 'x\ny'));
        expect(stats).toEqual({ added: 2, removed: 3 });
    });
});

describe('explorer helpers', () => {
    const list = [artifact('a', 'const a = 1', { title: 'Client', lang: 'ts' }), artifact('b', '# Notes', { title: 'Read me', lang: 'md', kind: 'markdown' }), artifact('c', '<b>x</b>', { title: 'Preview', lang: 'html', kind: 'html' }), artifact('d', 'const b = 2', { title: 'Server', lang: 'ts' })];

    it('groups by kind then language and filters across fields', () => {
        expect(groupArtifacts(list).map((group) => `${group.label}:${group.artifacts.map((entry) => entry.id).join(',')}`)).toEqual(['Code · ts:a,d', 'Documents · md:b', 'HTML · html:c']);
        expect(filterArtifacts(list, 'server').map((entry) => entry.id)).toEqual(['d']);
        expect(filterArtifacts(list, 'HTML').map((entry) => entry.id)).toEqual(['c']);
        expect(filterArtifacts(list, '  ')).toHaveLength(4);
    });

    it('builds a markdown bundle with fences longer than the content', () => {
        const bundle = artifactBundle([artifact('a', '```\ninner\n```', { title: 'Tricky', lang: 'md', kind: 'markdown' })], 'Conversation');
        expect(bundle).toContain('# Conversation');
        expect(bundle).toContain('## Tricky');
        expect(bundle).toContain('````md\n```\ninner\n```\n````');
        expect(bundle.endsWith('\n')).toBe(true);
    });
});
