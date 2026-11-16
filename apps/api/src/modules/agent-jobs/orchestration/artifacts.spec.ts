import { describe, expect, it } from 'vitest';
import { MAX_ARTIFACT_BYTES, boundArtifact, normalizeArtifactKind, normalizeArtifactName } from './artifacts';

describe('boundArtifact', () => {
    it('keeps small content untouched', () => {
        expect(boundArtifact('ok', 10)).toEqual({ text: 'ok', bytes: 2, truncated: false });
    });

    it('cuts at the byte budget and reports truncation', () => {
        const result = boundArtifact('x'.repeat(MAX_ARTIFACT_BYTES + 50));
        expect(result.truncated).toBe(true);
        expect(result.bytes).toBe(MAX_ARTIFACT_BYTES);
        expect(result.text).toHaveLength(MAX_ARTIFACT_BYTES);
    });

    it('never splits a multi-byte character or exceed the budget', () => {
        const result = boundArtifact('é'.repeat(10), 5);
        expect(result.truncated).toBe(true);
        expect(Buffer.byteLength(result.text, 'utf8')).toBeLessThanOrEqual(5);
        expect(result.text).toBe('éé');
    });
});

describe('artifact names and kinds', () => {
    it('accepts safe names and rejects traversal or separators', () => {
        expect(normalizeArtifactName('vitest-report.txt')).toBe('vitest-report.txt');
        expect(normalizeArtifactName(' coverage.json ')).toBe('coverage.json');
        for (const bad of ['../escape', 'a/b', 'a\\b', '.hidden', '', 'x'.repeat(81)]) expect(normalizeArtifactName(bad)).toBeNull();
    });

    it('falls back to other for unknown kinds', () => {
        expect(normalizeArtifactKind('test_report')).toBe('test_report');
        expect(normalizeArtifactKind('nope')).toBe('other');
    });
});
