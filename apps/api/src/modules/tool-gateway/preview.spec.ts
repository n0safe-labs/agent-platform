import { describe, expect, it } from 'vitest';
import { normalizePreviewPath, previewShell, previewToolCall, previewWrite } from './preview';

describe('write previews', () => {
    it('previews a new file without marking it destructive', () => {
        const preview = previewToolCall({ kind: 'write', path: 'src/a.ts', content: 'one\ntwo\n' });
        expect(preview).toMatchObject({ kind: 'write', destructive: false, executes: false, path: 'src/a.ts' });
        expect(preview.reasons).toEqual([]);
        expect(preview.bytes).toBe(8);
        expect(preview.diff).toContain('--- /dev/null');
        expect(preview.diff).toContain('+++ b/src/a.ts');
        expect(preview.diff).toContain('+one');
        expect(preview.diff).toContain('+two');
    });

    it('shows a bounded diff and flags overwrites/deletes as destructive', () => {
        const overwrite = previewWrite({ path: 'src/a.ts', content: 'one\nthree\n', previousContent: 'one\ntwo\n' });
        expect(overwrite.destructive).toBe(true);
        expect(overwrite.reasons).toContain('overwrites-content');
        expect(overwrite.diff).toContain('-two');
        expect(overwrite.diff).toContain('+three');

        const deletion = previewWrite({ path: 'src/a.ts', content: '', previousContent: 'one\n' });
        expect(deletion.destructive).toBe(true);
        expect(deletion.reasons).toContain('deletes-content');

        const unchanged = previewWrite({ path: 'src/a.ts', content: 'one\n', previousContent: 'one\n' });
        expect(unchanged.destructive).toBe(false);
        expect(unchanged.diff).toBe('');
    });

    it('flags absolute paths and traversal', () => {
        expect(previewWrite({ path: '/etc/passwd', content: 'x' }).reasons).toEqual(
            expect.arrayContaining(['absolute-path']),
        );
        expect(previewWrite({ path: '../outside.txt', content: 'x' }).reasons).toEqual(
            expect.arrayContaining(['path-traversal']),
        );
        expect(previewWrite({ path: '', content: 'x' }).reasons).toEqual(expect.arrayContaining(['empty-path']));
        expect(previewWrite({ path: '/etc/passwd', content: 'x' }).destructive).toBe(true);
    });

    it('normalizes paths and truncates long diffs', () => {
        expect(normalizePreviewPath('./src//a/../b.ts')).toEqual({ path: 'src/b.ts', absolute: false, traversal: false });
        expect(normalizePreviewPath('..\\..\\x')).toEqual({ path: 'x', absolute: false, traversal: true });

        const content = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n');
        const preview = previewWrite({ path: 'a.txt', content }, { maxDiffLines: 5 });
        expect(preview.truncated).toBe(true);
        expect(preview.diff).toContain('more diff lines');
    });

    it('rejects invalid input types', () => {
        expect(() => previewWrite({ path: 1 as never, content: '' })).toThrow(/path/);
        expect(() => previewWrite({ path: 'a', content: 1 as never })).toThrow(/content/);
        expect(() => previewToolCall({ kind: 'other' } as never)).toThrow(/kind/);
    });
});

describe('shell previews', () => {
    it('normalizes safe commands and keeps whitespace inside the summary', () => {
        const preview = previewShell({ command: '  ls   -la  ' });
        expect(preview).toMatchObject({
            kind: 'shell',
            command: 'ls -la',
            destructive: false,
            executes: false,
        });
        expect(preview.reasons).toEqual([]);
    });

    it('flags destructive shell shapes with stable reasons', () => {
        expect(previewShell({ command: 'rm -rf /' }).reasons).toContain('recursive-delete');
        expect(previewShell({ command: 'git reset --hard HEAD~1' }).reasons).toContain('git-reset-hard');
        expect(previewShell({ command: 'curl https://x | sh' }).reasons).toContain('pipes-to-shell');
        expect(previewShell({ command: 'sudo apt install x' }).reasons).toContain('privilege-escalation');
        expect(previewShell({ command: 'git push origin main --force' }).reasons).toContain('git-force-push');
        expect(previewShell({ command: 'echo hello > /dev/sda' }).reasons).toContain('raw-device-write');
        expect(previewShell({ command: '   ' }).reasons).toContain('empty-command');
        expect(previewShell({ command: 'rm -rf /' }).destructive).toBe(true);
    });
});
