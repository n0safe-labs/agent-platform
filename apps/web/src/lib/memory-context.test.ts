import { describe, expect, it } from 'vitest';
import {
    CHARS_PER_TOKEN,
    citationsFor,
    contextBudget,
    DEFAULT_BUDGET_HINTS,
    estimateTextTokens,
    estimateTokens,
    lintInstructions,
    lintSeverity,
} from './memory-context';
import type { MemoryRecord } from './memory';

const memory = (overrides: Partial<MemoryRecord> = {}): MemoryRecord => ({
    id: 'm1',
    scope: 'global',
    kind: 'fact',
    title: 'Staging deploys use make',
    body: 'Run make deploy ENV=staging.',
    tags: ['deploy'],
    author: 'agent',
    sourceJobId: null,
    pinned: false,
    uses: 0,
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
});

describe('token estimates', () => {
    it('rounds up characters at four per token', () => {
        expect(CHARS_PER_TOKEN).toBe(4);
        expect(estimateTokens(0)).toBe(0);
        expect(estimateTokens(4)).toBe(1);
        expect(estimateTokens(5)).toBe(2);
        expect(estimateTextTokens('abcd')).toBe(1);
    });
});

describe('citations', () => {
    it('keeps only memories in the project scopes, pinned first', () => {
        const rows = [
            memory({ id: 'global', pinned: false }),
            memory({ id: 'project', scope: 'github:acme/web', pinned: true }),
            memory({ id: 'other', scope: 'github:acme/api' }),
        ];
        const result = citationsFor(rows, ['global', 'github:acme/web', 'repo:github:acme/web'], '');
        expect(result.inScope.map((entry) => entry.memory.id)).toEqual(['project', 'global']);
        expect(result.matching).toEqual([]);
        expect(result.queryTerms).toEqual([]);
    });

    it('reports shared words, not a score', () => {
        const rows = [
            memory({ id: 'a', title: 'Staging deploy', body: 'Use make deploy for staging.', tags: [] }),
            memory({ id: 'b', title: 'Database backup', body: 'Run pg_dump nightly.', tags: ['database'] }),
        ];
        const result = citationsFor(rows, ['global'], 'How do we deploy to staging?');
        expect(result.queryTerms).toEqual(['deploy', 'staging']);
        expect(result.matching.map((entry) => entry.memory.id)).toEqual(['a']);
        expect(result.matching[0]?.matched).toEqual(['deploy', 'staging']);
        expect(result.inScope).toHaveLength(2);
    });

    it('does not offer an expired memory', () => {
        const now = new Date('2026-02-01T00:00:00.000Z').getTime();
        const rows = [memory({ id: 'old', expiresAt: '2026-01-01T00:00:00.000Z' }), memory({ id: 'live' })];
        expect(citationsFor(rows, ['global'], '', now).inScope.map((entry) => entry.memory.id)).toEqual(['live']);
    });
});

describe('context budget', () => {
    it('adds measured instructions to the hints and flags an overflow', () => {
        const rows = [memory({ body: 'x'.repeat(400) })];
        const budget = contextBudget({
            instructions: 'y'.repeat(400),
            memories: rows,
            scopes: ['global'],
            hints: { ...DEFAULT_BUDGET_HINTS, systemPrompt: 1000, standardsChars: 400, skillsCount: 2, memoryTokens: 5000, recentHistory: 1000, window: 5000 },
        });
        expect(budget.rows.map((row) => row.key)).toEqual(['system', 'instructions', 'standards', 'skills', 'memory', 'history']);
        expect(budget.rows[1]?.tokens).toBe(100);
        expect(budget.rows[3]?.tokens).toBe(50);
        expect(budget.total).toBe(1000 + 100 + 100 + 50 + budget.memoryAvailable + 1000);
        expect(budget.over).toBe(false);
        expect(budget.remaining).toBe(5000 - budget.total);
    });

    it('caps memory at the hint and marks a negative remainder', () => {
        const rows = [memory({ body: 'x'.repeat(4000) })];
        const budget = contextBudget({
            instructions: '',
            memories: rows,
            scopes: ['global'],
            hints: { ...DEFAULT_BUDGET_HINTS, systemPrompt: 100, standardsChars: 0, skillsCount: 0, memoryTokens: 50, recentHistory: 0, window: 100 },
        });
        expect(budget.memoryAvailable).toBeGreaterThan(50);
        expect(budget.rows.find((row) => row.key === 'memory')?.tokens).toBe(50);
        expect(budget.over).toBe(true);
        expect(budget.remaining).toBeLessThan(0);
    });
});

describe('instructions linter', () => {
    it('explains empty instructions instead of listing missing commands', () => {
        expect(lintInstructions('   ')).toEqual([
            { rule: 'empty', severity: 'info', message: 'No project instructions: the agent gets no project-specific build, test or convention guidance.' },
        ]);
        expect(lintSeverity(lintInstructions(''))).toBe('info');
    });

    it('passes instructions with commands and concrete rules', () => {
        const text = ['## Commands', '- Build: `npm run build`', '- Test: `pnpm test`', '', '## Conventions', '- Use tabs.', '- Never edit generated files.'].join('\n');
        expect(lintInstructions(text)).toEqual([]);
        expect(lintSeverity([])).toBeNull();
    });

    it('flags vague passages with their line', () => {
        const findings = lintInstructions('# Rules\nBe careful with the database.\nUse best practices.');
        expect(findings.filter((finding) => finding.rule === 'vague')).toHaveLength(2);
        expect(findings.find((finding) => finding.rule === 'vague')?.line).toBe(2);
        expect(findings.some((finding) => finding.rule === 'missing-build')).toBe(true);
        expect(findings.some((finding) => finding.rule === 'missing-test')).toBe(true);
    });

    it('catches opposite directives and exclusive choices', () => {
        const opposite = lintInstructions('Always run the tests.\nNever run the tests.\nBuild with npm run build.');
        const contradiction = opposite.find((finding) => finding.rule === 'contradiction');
        expect(contradiction?.severity).toBe('error');
        expect(contradiction?.message).toContain('run tests');
        expect(contradiction?.line).toBe(2);

        const tabs = lintInstructions('Use tabs for indentation.\nUse spaces for indentation.\nTest with npm test.\nBuild with npm run build.');
        expect(tabs.some((finding) => finding.rule === 'contradiction' && finding.message.includes('tabs'))).toBe(true);

        const agreeing = lintInstructions('Do not use tabs.\nUse spaces instead.\nTest with npm test.\nBuild with npm run build.');
        expect(agreeing.some((finding) => finding.rule === 'contradiction' && finding.message.includes('tabs'))).toBe(false);
    });

    it('flags missing build and test commands separately', () => {
        const missingTest = lintInstructions('Build with `cargo build`.');
        expect(missingTest.map((finding) => finding.rule)).toEqual(['missing-test']);
        const missingBuild = lintInstructions('Test with `pytest`.');
        expect(missingBuild.map((finding) => finding.rule)).toEqual(['missing-build']);
    });

    it('warns when the instructions outgrow the guidance budget', () => {
        const findings = lintInstructions(`${'word '.repeat(2000)}\nBuild with npm run build.\nTest with npm test.`);
        expect(findings.map((finding) => finding.rule)).toContain('long');
    });

    it('summarises the worst severity', () => {
        const findings = lintInstructions('Be careful.\nAlways run the tests.\nNever run the tests.');
        expect(lintSeverity(findings)).toBe('error');
    });
});
