import { describe, expect, it } from 'vitest';
import { appendBounded, boundText, isSha, LOG_FORMAT, MAX_RANGE_COMMITS, parseCommitLog, refspecs, safeRevision } from './range-diff';

describe('safeRevision', () => {
    it('accepts branches, tags and commits', () => {
        for (const value of ['main', 'release/1.4', 'v1.4.0', 'feature/login-fix', 'abcdef1234', 'user@host-tag']) expect(safeRevision(value)).toBe(true);
    });
    it('refuses anything git could read as an option or an expression', () => {
        for (const value of ['--upload-pack=evil', '-x', 'a..b', 'a...b', 'HEAD~1', 'a^', 'a b', 'a:b', 'a@{1}', '', 'ref/', 'a;b', 'x.lock']) expect(safeRevision(value)).toBe(false);
    });
});

describe('refspecs', () => {
    it('gives each revision its own local name', () => {
        expect(refspecs(['main', 'abc1234'])).toEqual(['+main:refs/review/0', '+abc1234:refs/review/1']);
    });
});

describe('boundText', () => {
    it('keeps short text and cuts long text at a line when it can', () => {
        expect(boundText('abc', 10)).toEqual({ text: 'abc', truncated: false });
        const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
        const cut = boundText(lines, 100);
        expect(cut.truncated).toBe(true);
        expect(cut.text.length).toBeLessThanOrEqual(100);
        expect(cut.text.endsWith('\n')).toBe(false);
        expect(lines.startsWith(cut.text)).toBe(true);
    });
    it('cuts hard when there is no line break', () => {
        expect(boundText('x'.repeat(50), 20)).toEqual({ text: 'x'.repeat(20), truncated: true });
    });
});

describe('parseCommitLog', () => {
    const sha = (n: number) => String(n).padStart(40, '0');
    it('reads records written with the log format', () => {
        expect(LOG_FORMAT).toContain('%H');
        const raw = `${sha(1)}\x1fAda\x1ffix login\x1e\n${sha(2)}\x1fLin\x1fadd test\x1e\n`;
        expect(parseCommitLog(raw)).toEqual([
            { sha: sha(1), author: 'Ada', message: 'fix login' },
            { sha: sha(2), author: 'Lin', message: 'add test' },
        ]);
    });
    it('ignores junk and bounds the list', () => {
        expect(parseCommitLog('')).toEqual([]);
        expect(parseCommitLog('not a commit\x1fx\x1fy\x1e')).toEqual([]);
        const many = Array.from({ length: 150 }, (_, i) => `${sha(i + 1)}\x1fa\x1fm\x1e`).join('');
        expect(parseCommitLog(many)).toHaveLength(MAX_RANGE_COMMITS);
    });
});

describe('appendBounded', () => {
    it('joins pieces until the budget runs out, then stops', () => {
        let state = { patch: '', truncated: false };
        state = appendBounded(state, 'aaaa', 12);
        state = appendBounded(state, 'bbbb', 12);
        expect(state).toEqual({ patch: 'aaaa\nbbbb', truncated: false });
        state = appendBounded(state, 'cccccccc', 12);
        expect(state.truncated).toBe(true);
        expect(state.patch.length).toBeLessThanOrEqual(12);
        expect(appendBounded(state, 'dddd', 12)).toBe(state);
    });
});

describe('isSha', () => {
    it('recognises commit ids', () => {
        expect(isSha('abcdef1')).toBe(true);
        expect(isSha('main')).toBe(false);
    });
});
