import { describe, expect, it } from 'vitest';
import { BUILTIN_PLAYBOOKS } from './builtin-playbooks';
import { planSeed } from './playbook-seed';
import { MAX_TEMPLATE_CHARS, templateError } from './playbook-template';
import { playbookError } from './playbook-validate';

describe('built-in playbooks', () => {
    it('are valid: unique slugs, known keys, targets declared, within the size limit', () => {
        expect(new Set(BUILTIN_PLAYBOOKS.map((p) => p.slug)).size).toBe(BUILTIN_PLAYBOOKS.length);
        expect(BUILTIN_PLAYBOOKS.map((p) => p.slug)).toEqual(['onboard-repository', 'security-review-pr', 'security-review-repository', 'release-readiness', 'dependency-health', 'flaky-test-hunt', 'docs-drift', 'incident-triage', 'smoke-test-environment', 'weekly-summary']);
        for (const p of BUILTIN_PLAYBOOKS) {
            expect(playbookError(p), p.slug).toBeNull();
            expect(templateError(p.instruction, p.variables), p.slug).toBeNull();
            expect(p.instruction.length, p.slug).toBeLessThan(MAX_TEMPLATE_CHARS);
        }
    });
    it('say they write to Project notes, and stay read-only', () => {
        expect(BUILTIN_PLAYBOOKS.find((p) => p.slug === 'onboard-repository')!.instruction).toContain('knowledge_write');
        expect(BUILTIN_PLAYBOOKS.find((p) => p.slug === 'onboard-repository')!.instruction).toContain('memory_save');
        expect(BUILTIN_PLAYBOOKS.find((p) => p.slug === 'onboard-repository')!.instruction).toContain('scope: "repository"');
        expect(BUILTIN_PLAYBOOKS.find((p) => p.slug === 'flaky-test-hunt')!.instruction).toContain('run_tests');
    });
});

describe('planSeed', () => {
    it('inserts everything on an empty table, then nothing on the next start', () => {
        const first = planSeed([]);
        expect(first.filter((a) => a.kind === 'insert')).toHaveLength(BUILTIN_PLAYBOOKS.length);
        const stored = first.map((a) => (a.kind === 'insert' ? { slug: a.values.slug, builtin: true, version: a.values.version! } : null)).filter(Boolean) as Array<{ slug: string; builtin: boolean; version: number }>;
        expect(planSeed(stored)).toEqual([]);
    });
    it('refreshes outdated built-ins when the shipped version grows, and never touches a custom row with the same slug', () => {
        const rows = [{ slug: 'weekly-summary', builtin: true, version: 1 }, { slug: 'docs-drift', builtin: false, version: 0 }];
        const actions = planSeed(rows, BUILTIN_PLAYBOOKS, 2);
        expect(actions.filter((a) => a.kind === 'update').map((a) => (a as { slug: string }).slug)).toEqual(['weekly-summary']);
        expect(actions.some((a) => a.kind === 'insert' && a.values.slug === 'docs-drift')).toBe(false);
        expect(actions.some((a) => a.kind === 'update' && (a as { slug: string }).slug === 'docs-drift')).toBe(false);
    });
});
