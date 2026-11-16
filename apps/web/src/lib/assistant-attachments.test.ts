import { describe, expect, it } from 'vitest';
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_TEXT_BYTES, attachmentContext, describeAttachment, formatBytes, toAttachment, validateAttachment } from './assistant-attachments';

const file = (name: string, type: string, size: number) => ({ name, type, size });

describe('validateAttachment', () => {
    it('accepts markdown, text and code by extension even without a MIME type', () => {
        expect(validateAttachment(file('notes.md', '', 120), 0)).toEqual({ ok: true, kind: 'text' });
        expect(validateAttachment(file('a.ts', '', 120), 0)).toEqual({ ok: true, kind: 'text' });
        expect(validateAttachment(file('plain', 'text/plain', 120), 0)).toEqual({ ok: true, kind: 'text' });
    });

    it('accepts images within their own limit', () => {
        expect(validateAttachment(file('shot.png', 'image/png', 300_000), 0)).toEqual({ ok: true, kind: 'image' });
        expect(validateAttachment(file('big.png', 'image/png', MAX_IMAGE_BYTES + 1), 0).ok).toBe(false);
    });

    it('refuses too many, too large, empty and unsupported files', () => {
        expect(validateAttachment(file('a.md', '', 1), MAX_ATTACHMENTS)).toMatchObject({ ok: false, reason: expect.stringContaining('up to') });
        expect(validateAttachment(file('big.txt', 'text/plain', MAX_TEXT_BYTES + 1), 0)).toMatchObject({ ok: false, reason: expect.stringContaining('too large') });
        expect(validateAttachment(file('empty.md', '', 0), 0).ok).toBe(false);
        expect(validateAttachment(file('archive.zip', 'application/zip', 100), 0)).toMatchObject({ ok: false, reason: expect.stringContaining('not text') });
    });
});

describe('attachment context', () => {
    it('formats sizes', () => {
        expect(formatBytes(900)).toBe('900 B');
        expect(formatBytes(12_400)).toBe('12 KB');
        expect(formatBytes(2_500_000)).toBe('2.5 MB');
    });

    it('turns text into a fenced block and an image into a line', () => {
        const text = toAttachment(file('deploy.md', 'text/markdown', 40), 'run make deploy');
        const image = toAttachment(file('shot.png', 'image/png', 2048), null);
        expect(describeAttachment(text)).toBe('File: deploy.md\n\n```md\nrun make deploy\n```');
        expect(describeAttachment(image)).toBe('Image: shot.png (image/png, 2.0 KB)');
        expect(attachmentContext([])).toBe('');
        expect(attachmentContext([text, image])).toContain('Attached files:');
        expect(attachmentContext([text, image])).toContain('run make deploy');
    });

    it('clips text to the limit', () => {
        const attachment = toAttachment(file('a.txt', 'text/plain', 1), 'x'.repeat(100_000));
        expect(attachment.text?.length).toBe(40_000);
    });
});
