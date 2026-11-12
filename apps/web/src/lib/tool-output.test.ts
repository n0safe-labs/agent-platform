import { describe, expect, it } from 'vitest';
import { extensionOf, parseDiff, parseListing, parseRead, parseSearch, parseStatus, shellBody, stripAnsi } from './tool-output';

describe('parseSearch', () => {
    it('groups ripgrep and grep lines by file, in order', () => {
        const groups = parseSearch('src/a.ts:3:const x = 1;\nsrc/a.ts:9:  return x;\nlib/b.ts:12:x()');
        expect(groups).toEqual([
            { path: 'src/a.ts', matches: [{ line: 3, text: 'const x = 1;' }, { line: 9, text: '  return x;' }] },
            { path: 'lib/b.ts', matches: [{ line: 12, text: 'x()' }] },
        ]);
    });

    it('keeps colons inside the matched text', () => {
        expect(parseSearch('a.ts:1:url = "http://x:80"')?.[0].matches[0].text).toBe('url = "http://x:80"');
    });

    it('is not fooled by output that is not a search result', () => {
        expect(parseSearch('No matches')).toBeNull();
        expect(parseSearch('rg: error: something went wrong\nusage: rg [OPTIONS]')).toBeNull();
        expect(parseSearch('')).toBeNull();
    });
});

describe('parseDiff', () => {
    const diff = ['diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,2 +1,2 @@', ' keep', '-old', '+new', '+more', ''].join('\n');

    it('classifies lines and counts changes', () => {
        const parsed = parseDiff(diff)!;
        expect(parsed.files).toBe(1);
        expect(parsed.additions).toBe(2);
        expect(parsed.deletions).toBe(1);
        expect(parsed.lines.map((line) => line.kind)).toEqual(['file', 'meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'add', 'add']);
        expect(parsed.lines[0].text).toBe('src/a.ts');
    });

    it('does not mistake the +++ and --- headers for changes', () => {
        expect(parseDiff(diff)!.additions).toBe(2);
    });

    it('is null for text that is not a diff, including a --stat summary', () => {
        expect(parseDiff('No changes yet')).toBeNull();
        expect(parseDiff(' src/a.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)')).toBeNull();
    });
});

describe('parseRead', () => {
    it('numbers plain text from the start line and keeps numbers the tool already added', () => {
        expect(parseRead('a\nb\n')).toEqual([{ n: 1, text: 'a' }, { n: 2, text: 'b' }]);
        expect(parseRead('a\nb', 10)?.map((line) => line.n)).toEqual([10, 11]);
        expect(parseRead('40: x\n41: y')).toEqual([{ n: 40, text: 'x' }, { n: 41, text: 'y' }]);
        expect(parseRead('  ')).toBeNull();
    });
});

describe('parseStatus and parseListing', () => {
    it('reads git status --short', () => {
        expect(parseStatus(' M src/a.ts\n?? new.ts\nD  gone.ts\nA  added.ts')).toEqual([
            { code: 'M', label: 'modified', path: 'src/a.ts' },
            { code: '??', label: 'untracked', path: 'new.ts' },
            { code: 'D', label: 'deleted', path: 'gone.ts' },
            { code: 'A', label: 'added', path: 'added.ts' },
        ]);
        expect(parseStatus('No changes yet')).toBeNull();
    });

    it('reads a listing and its overflow marker', () => {
        expect(parseListing('src:\nlib/\na.ts\nb.ts\n... 7 more')).toEqual({ path: 'src', dirs: ['lib/'], files: ['a.ts', 'b.ts'], more: 7 });
        expect(parseListing('not a listing')).toBeNull();
    });
});

describe('shellBody, stripAnsi and extensionOf', () => {
    it('separates the exit line, the output and stderr', () => {
        expect(shellBody('exit code 1\nout line\n[stderr]\nboom\n')).toEqual({ body: 'out line', stderr: 'boom' });
        expect(shellBody('[timed out after 5s]\nexit code 1\n')).toEqual({ body: '', stderr: '' });
        expect(shellBody('exit code 0\n\u001b[32mok\u001b[0m')).toEqual({ body: 'ok', stderr: '' });
    });

    it('strips colour codes', () => {
        expect(stripAnsi('\u001b[1;31mred\u001b[0m')).toBe('red');
    });

    it('finds the extension of a path', () => {
        expect(extensionOf('src/a.test.ts')).toBe('ts');
        expect(extensionOf('Makefile')).toBe('');
        expect(extensionOf('.gitignore')).toBe('');
    });
});
