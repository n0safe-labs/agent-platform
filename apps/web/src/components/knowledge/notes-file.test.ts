import { describe, expect, it } from 'vitest';
import { markdownFileName, noteBody, noteTitle } from './notes-file';

describe('Markdown notes', () => {
    it('reads the title from the frontmatter, else from the filename', () => {
        expect(noteTitle('runbook.md', '---\ntitle: "Deploying to staging"\n---\n\n# Deploy\n')).toBe('Deploying to staging');
        expect(noteTitle('Rollback.md', '# Rollback\n')).toBe('Rollback');
        expect(noteTitle('.md', '')).toBe('Untitled');
    });

    it('drops the frontmatter from the body and keeps the rest', () => {
        expect(noteBody('---\ntitle: Deploy\n---\n\n# Deploy\n')).toBe('\n# Deploy\n');
        expect(noteBody('# Deploy\n')).toBe('# Deploy\n');
    });

    it('makes a safe file name out of the title', () => {
        expect(markdownFileName('Deploying to Staging!')).toBe('deploying-to-staging.md');
        expect(markdownFileName('???')).toBe('note.md');
    });
});
