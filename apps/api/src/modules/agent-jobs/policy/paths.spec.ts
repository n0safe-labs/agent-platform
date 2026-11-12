import { describe, expect, it } from 'vitest';
import { matchesPattern, pathRulesOf, violations } from './paths';

describe('matchesPattern', () => {
    it('a trailing slash means the directory and everything below', () => {
        expect(matchesPattern('docs/a/b.md', 'docs/')).toBe(true);
        expect(matchesPattern('docs', 'docs/')).toBe(false);
        expect(matchesPattern('mydocs/a.md', 'docs/')).toBe(false);
    });
    it('* stays inside one directory, ** crosses them', () => {
        expect(matchesPattern('README.md', '*.md')).toBe(true);
        expect(matchesPattern('docs/a.md', '*.md')).toBe(false);
        expect(matchesPattern('docs/a.md', '**/*.md')).toBe(true);
        expect(matchesPattern('a.md', '**/*.md')).toBe(true);
        expect(matchesPattern('src/deep/x.ts', 'src/**/*.ts')).toBe(true);
        expect(matchesPattern('src/x.ts', 'src/**/*.ts')).toBe(true);
    });
    it('escapes regex characters and ignores case and a leading slash', () => {
        expect(matchesPattern('a.b', 'a.b')).toBe(true);
        expect(matchesPattern('axb', 'a.b')).toBe(false);
        expect(matchesPattern('Docs/X.md', '/docs/')).toBe(true);
    });
    it('an empty pattern matches nothing', () => expect(matchesPattern('a', '  ')).toBe(false));
});

describe('violations', () => {
    it('allows everything without rules', () => expect(violations(['a', 'b/c'], { allow: [], block: [] })).toEqual([]));
    it('blocks win over allows', () => {
        const out = violations(['src/a.ts', 'src/secret/k.ts'], { allow: ['src/'], block: ['src/secret/'] });
        expect(out.map((entry) => entry.path)).toEqual(['src/secret/k.ts']);
    });
    it('an allow list refuses files outside it', () => {
        const out = violations(['docs/a.md', 'src/a.ts'], { allow: ['docs/'], block: [] });
        expect(out).toEqual([{ path: 'src/a.ts', reason: 'outside the paths the policy allows' }]);
    });
});

describe('pathRulesOf', () => {
    it('prefers the snapshot, falls back to the configuration', () => {
        expect(pathRulesOf({ blockedPaths: ['x/'] }, { allowedPaths: ['y/'], blockedPaths: ['z/'] })).toEqual({ allow: ['y/'], block: ['x/'] });
        expect(pathRulesOf(null, null)).toEqual({ allow: [], block: [] });
    });
});
