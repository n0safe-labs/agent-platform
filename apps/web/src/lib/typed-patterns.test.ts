import { describe, expect, it } from 'vitest';
import { composeName, composePath, describeName, describePath, parseName, parsePath, pathProblem } from './typed-patterns';

describe('name patterns', () => {
    it('composes each shape, and ignores stars the person typed into the value', () => {
        expect(composeName('any', 'ignored')).toBe('*');
        expect(composeName('exact', 'acme/api')).toBe('acme/api');
        expect(composeName('starts', 'acme/')).toBe('acme/*');
        expect(composeName('ends', '-api')).toBe('*-api');
        expect(composeName('contains', 'portal')).toBe('*portal*');
        expect(composeName('starts', 'ac*me')).toBe('acme*');
        expect(composeName('starts', '')).toBe('*');
        expect(composeName('custom', ' a*b*c ')).toBe('a*b*c');
    });

    it('reads a pattern back into the same shapes, and keeps the rest as custom', () => {
        expect(parseName('')).toEqual({ mode: 'any', value: '' });
        expect(parseName('*')).toEqual({ mode: 'any', value: '' });
        expect(parseName('PROJ')).toEqual({ mode: 'exact', value: 'PROJ' });
        expect(parseName('acme/*')).toEqual({ mode: 'starts', value: 'acme/' });
        expect(parseName('*-api')).toEqual({ mode: 'ends', value: '-api' });
        expect(parseName('*portal*')).toEqual({ mode: 'contains', value: 'portal' });
        expect(parseName('a*b')).toEqual({ mode: 'custom', value: 'a*b' });
        expect(parseName('**')).toEqual({ mode: 'custom', value: '**' });
    });

    it('round-trips every non-custom shape', () => {
        for (const [mode, value] of [['exact', 'acme/api'], ['starts', 'acme/'], ['ends', '-api'], ['contains', 'portal']] as const) {
            expect(parseName(composeName(mode, value))).toEqual({ mode, value });
        }
    });

    it('describes a pattern in words', () => {
        expect(describeName('*')).toBe('anything');
        expect(describeName('acme/*')).toBe('starts with acme/');
        expect(describeName('PROJ')).toBe('PROJ');
    });
});

describe('path patterns', () => {
    it('composes the shapes people mean', () => {
        expect(composePath('folder', '/src/payments/')).toBe('src/payments/');
        expect(composePath('type-anywhere', '.md')).toBe('**/*.md');
        expect(composePath('type-root', '*.lock')).toBe('*.lock');
        expect(composePath('name-anywhere', 'package-lock.json')).toBe('**/package-lock.json');
        expect(composePath('file', '/docs/CHANGELOG.md')).toBe('docs/CHANGELOG.md');
        expect(composePath('custom', ' src/**/*.test.ts ')).toBe('src/**/*.test.ts');
        expect(composePath('folder', '')).toBe('');
        expect(composePath('type-anywhere', '')).toBe('');
    });

    it('reads a pattern back, including the written-out folder form', () => {
        expect(parsePath('docs/')).toEqual({ kind: 'folder', value: 'docs' });
        expect(parsePath('src/**')).toEqual({ kind: 'folder', value: 'src' });
        expect(parsePath('**/*.md')).toEqual({ kind: 'type-anywhere', value: 'md' });
        expect(parsePath('*.lock')).toEqual({ kind: 'type-root', value: 'lock' });
        expect(parsePath('**/package-lock.json')).toEqual({ kind: 'name-anywhere', value: 'package-lock.json' });
        expect(parsePath('docs/CHANGELOG.md')).toEqual({ kind: 'file', value: 'docs/CHANGELOG.md' });
        expect(parsePath('src/**/*.test.ts')).toEqual({ kind: 'custom', value: 'src/**/*.test.ts' });
    });

    it('round-trips every non-custom kind', () => {
        for (const [kind, value] of [['folder', 'src/payments'], ['type-anywhere', 'md'], ['type-root', 'lock'], ['name-anywhere', 'Makefile'], ['file', 'docs/a.md']] as const) {
            expect(parsePath(composePath(kind, value))).toEqual({ kind, value });
        }
    });

    it('describes a rule in words', () => {
        expect(describePath('docs/')).toBe('folder docs/');
        expect(describePath('**/*.md')).toBe('every .md file');
        expect(describePath('*.lock')).toBe('.lock files in the root');
        expect(describePath('a/**/b')).toBe('pattern a/**/b');
    });

    it('refuses what cannot be a repository path', () => {
        expect(pathProblem('')).toBe('Enter a path');
        expect(pathProblem('../secrets')).toBe('A path cannot contain ..');
        expect(pathProblem('src/../x')).toBe('A path cannot contain ..');
        expect(pathProblem('a\nb')).toBe('No line breaks or tabs');
        expect(pathProblem('x'.repeat(301))).toMatch(/Too long/);
        expect(pathProblem('src/payments/')).toBeNull();
    });
});
