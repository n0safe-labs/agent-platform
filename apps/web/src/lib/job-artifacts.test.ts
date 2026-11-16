import { describe, expect, it } from 'vitest';
import { IMAGE_PREVIEW_BYTES, TEXT_PREVIEW_BYTES, artifactPreviewKind, artifactPreviewMime, formatArtifactBytes, previewGuard, truncatePreview } from './job-artifacts';

describe('artifact preview typing', () => {
    it('types by artifact kind and by name', () => {
        expect(artifactPreviewKind({ name: 'report.txt', kind: 'test_report' })).toBe('log');
        expect(artifactPreviewKind({ name: 'run.log', kind: 'other' })).toBe('log');
        expect(artifactPreviewKind({ name: 'coverage.json', kind: 'coverage' })).toBe('json');
        expect(artifactPreviewKind({ name: 'notes.md', kind: 'other' })).toBe('text');
        expect(artifactPreviewKind({ name: 'shot.PNG' })).toBe('image');
        expect(artifactPreviewKind({ name: 'diagram.svg' })).toBe('image');
    });

    it('blocks oversized previews and hands images the right MIME', () => {
        expect(previewGuard({ name: 'big.log', kind: 'log', bytes: TEXT_PREVIEW_BYTES + 1 }).blocked).toBe('too-large');
        expect(previewGuard({ name: 'big.png', bytes: IMAGE_PREVIEW_BYTES + 1 }).blocked).toBe('too-large');
        expect(previewGuard({ name: 'ok.png', bytes: 2048 })).toMatchObject({ kind: 'image', blocked: null });
        expect(previewGuard({ name: 'mask.bin' })).toMatchObject({ blocked: null });
        expect(artifactPreviewMime('image', 'x.svg')).toBe('image/svg+xml');
        expect(artifactPreviewMime('json', 'x.json')).toBe('application/json;charset=utf-8');
        expect(artifactPreviewMime('text', 'x.txt')).toBe('text/plain;charset=utf-8');
    });

    it('formats sizes and cuts a preview at the text ceiling', () => {
        expect(formatArtifactBytes(12)).toBe('12 B');
        expect(formatArtifactBytes(2048)).toBe('2.0 kB');
        expect(formatArtifactBytes(2 * 1024 * 1024)).toBe('2.0 MB');
        expect(truncatePreview('abcdef', 3)).toEqual({ text: 'abc', truncated: true });
        expect(truncatePreview('ab', 3)).toEqual({ text: 'ab', truncated: false });
    });
});
