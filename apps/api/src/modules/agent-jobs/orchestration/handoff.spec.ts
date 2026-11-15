import { describe, expect, it } from 'vitest';
import {
    assertHandoff,
    formatHandoffIssues,
    HandoffError,
    parseHandoffJson,
    validateHandoff,
} from './handoff';

const issuePaths = (input: unknown): string[] => {
    const result = validateHandoff(input);
    if (result.ok) throw new Error('expected invalid handoff');
    return result.issues.map((issue) => issue.path);
};

describe('validateHandoff', () => {
    it('accepts a minimal result and fills safe defaults', () => {
        const result = validateHandoff({ summary: '  done  ' });
        expect(result).toEqual({
            ok: true,
            value: { summary: 'done', status: 'success', files: [], tests: [], blockers: [], artifacts: [] },
        });
    });

    it('accepts a complete result', () => {
        const result = validateHandoff({
            summary: 'implemented and tested',
            status: 'partial',
            files: [{ path: 'src/a.ts', change: 'modified', summary: 'changed' }],
            tests: [{ name: 'unit', status: 'passed', command: 'bun test', durationMs: 12 }],
            blockers: [{ summary: 'needs a token', severity: 'high', needs: 'token' }],
            artifacts: [{ name: 'patch', kind: 'patch', path: 'out.patch' }],
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.files[0]).toEqual({ path: 'src/a.ts', change: 'modified', summary: 'changed' });
        expect(result.value.tests[0]).toEqual({ name: 'unit', status: 'passed', command: 'bun test', durationMs: 12 });
        expect(result.value.blockers[0]).toEqual({ summary: 'needs a token', severity: 'high', needs: 'token' });
        expect(result.value.artifacts[0]).toEqual({ name: 'patch', kind: 'patch', path: 'out.patch' });
    });

    it('rejects a missing, blank or oversized summary', () => {
        expect(issuePaths({})).toContain('summary');
        expect(issuePaths({ summary: '   ' })).toContain('summary');
        expect(issuePaths({ summary: 'x'.repeat(4_001) })).toContain('summary');
    });

    it('rejects non-objects and unknown fields', () => {
        expect(issuePaths(null)).toHaveLength(1);
        expect(issuePaths('text')).toHaveLength(1);
        expect(issuePaths({ summary: 'ok', extra: true })).toContain('');
        expect(issuePaths({ summary: 'ok', files: [{ path: 'a.ts', extra: true }] }).some((path) => path.startsWith('files'))).toBe(true);
    });

    it('enforces collection bounds', () => {
        const files = Array.from({ length: 201 }, (_, index) => ({ path: `src/f${index}.ts` }));
        expect(issuePaths({ summary: 'ok', files })).toContain('files');
        expect(issuePaths({ summary: 'ok', tests: Array.from({ length: 101 }, (_, index) => ({ name: `t${index}` })) })).toContain('tests');
        expect(issuePaths({ summary: 'ok', blockers: Array.from({ length: 51 }, (_, index) => ({ summary: `b${index}` })) })).toContain(
            'blockers',
        );
    });

    it('rejects unsafe file paths', () => {
        expect(issuePaths({ summary: 'ok', files: [{ path: '../etc/passwd' }] })).toContain('files.0.path');
        expect(issuePaths({ summary: 'ok', files: [{ path: '/etc/passwd' }] })).toContain('files.0.path');
        expect(issuePaths({ summary: 'ok', files: [{ path: 'C:\\temp\\x' }] })).toContain('files.0.path');
        expect(issuePaths({ summary: 'ok', files: [{ path: 'src/../../x' }] })).toContain('files.0.path');
    });

    it('rejects malformed tests and artifacts', () => {
        expect(issuePaths({ summary: 'ok', tests: [{ name: 't', status: 'flaky' }] })).toContain('tests.0.status');
        expect(issuePaths({ summary: 'ok', tests: [{ name: 't', durationMs: -1 }] })).toContain('tests.0.durationMs');
        expect(issuePaths({ summary: 'ok', artifacts: [{ name: 'log' }] })).toContain('artifacts.0');
        expect(issuePaths({ summary: 'ok', artifacts: [{ name: 'log', url: 'file:///tmp/x' }] })).toContain('artifacts.0.url');
        expect(issuePaths({ summary: 'ok', blockers: [{ summary: 'x', severity: 'urgent' }] })).toContain('blockers.0.severity');
    });
});

describe('parseHandoffJson', () => {
    it('parses valid JSON and reports invalid JSON', () => {
        expect(parseHandoffJson('{"summary":"ok"}')).toMatchObject({ ok: true });
        const broken = parseHandoffJson('{nope');
        expect(broken.ok).toBe(false);
        if (!broken.ok) expect(broken.issues[0]?.message).toMatch(/not valid JSON/);
        expect(parseHandoffJson(42 as never).ok).toBe(false);
    });
});

describe('assertHandoff', () => {
    it('returns the parsed value or throws with every issue', () => {
        expect(assertHandoff({ summary: 'ok' }).summary).toBe('ok');
        try {
            assertHandoff({ summary: '' });
            throw new Error('expected assertHandoff to throw');
        } catch (error) {
            expect(error).toBeInstanceOf(HandoffError);
            expect((error as HandoffError).issues.some((issue) => issue.path === 'summary')).toBe(true);
            expect((error as HandoffError).message).toMatch(/^invalid handoff: /);
        }
    });

    it('formats issues with and without paths', () => {
        expect(
            formatHandoffIssues([
                { path: 'files.0.path', message: 'bad path' },
                { path: '', message: 'not an object' },
            ]),
        ).toBe('files.0.path: bad path; not an object');
    });
});
