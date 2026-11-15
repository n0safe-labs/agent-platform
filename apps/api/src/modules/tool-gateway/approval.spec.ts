import { describe, expect, it } from 'vitest';
import {
    ApprovalPolicy,
    matchesCommandPattern,
    type ApprovalPolicyOptions,
    type ApprovalRule,
} from './approval';

function decide(
    rules: ApprovalRule[],
    request: Parameters<ApprovalPolicy['decide']>[0],
    options: ApprovalPolicyOptions = {},
) {
    return new ApprovalPolicy(rules, options).decide(request);
}

describe('ApprovalPolicy', () => {
    it('uses the first matching rule and honors priority', () => {
        const rules: ApprovalRule[] = [
            { id: 'low', tool: 'repo.write', decision: 'deny', reason: 'low', priority: 1 },
            { id: 'high', tool: 'repo.write', decision: 'allow', reason: 'high', priority: 10 },
        ];
        expect(decide(rules, { tool: 'repo.write' })).toMatchObject({ decision: 'allow', reason: 'high', ruleId: 'high' });
    });

    it('matches repository globs, roles and paths', () => {
        const rules: ApprovalRule[] = [
            {
                id: 'docs',
                tool: 'repo.write',
                repository: 'acme/*',
                role: ['issue_solver'],
                path: 'docs/**',
                decision: 'allow',
                reason: 'docs-only',
            },
        ];
        expect(
            decide(rules, {
                tool: 'repo.write',
                repository: 'acme/site',
                role: 'issue_solver',
                paths: ['docs/guide.md'],
            }),
        ).toMatchObject({ decision: 'allow', ruleId: 'docs' });
        expect(
            decide(rules, {
                tool: 'repo.write',
                repository: 'other/site',
                role: 'issue_solver',
                paths: ['docs/guide.md'],
            }),
        ).toMatchObject({ decision: 'needs-approval' });
        expect(
            decide(rules, {
                tool: 'repo.write',
                repository: 'acme/site',
                role: 'code_reviewer',
                paths: ['docs/guide.md'],
            }),
        ).toMatchObject({ decision: 'needs-approval' });
        expect(
            decide(rules, {
                tool: 'repo.write',
                repository: 'acme/site',
                role: 'issue_solver',
                paths: ['src/a.ts'],
            }),
        ).toMatchObject({ decision: 'needs-approval' });
    });

    it('matches command globs', () => {
        const rules: ApprovalRule[] = [
            { id: 'tests', tool: 'shell.run', command: 'npm test*', decision: 'allow', reason: 'tests-only' },
        ];
        expect(decide(rules, { tool: 'shell.run', command: 'npm   test -- --run' })).toMatchObject({
            decision: 'allow',
            ruleId: 'tests',
        });
        expect(decide(rules, { tool: 'shell.run', command: 'npm publish' })).toMatchObject({
            decision: 'needs-approval',
        });
        expect(decide(rules, { tool: 'shell.run' })).toMatchObject({ decision: 'needs-approval' });
    });

    it('applies the request default and the policy default', () => {
        expect(decide([], { tool: 'repo.read', defaultDecision: 'allow' })).toEqual({
            decision: 'allow',
            reason: 'tool default: allow',
        });
        expect(decide([], { tool: 'repo.read' })).toEqual({
            decision: 'needs-approval',
            reason: 'no approval rule matched',
        });
        expect(decide([], { tool: 'repo.read' }, { defaultDecision: 'deny' })).toMatchObject({ decision: 'deny' });
    });

    it('validates rules', () => {
        expect(
            () =>
                new ApprovalPolicy([
                    { tool: 'x', decision: 'deny', reason: '   ' },
                ]),
        ).toThrow(/reason/);
        expect(
            () =>
                new ApprovalPolicy([
                    { tool: '   ', decision: 'allow', reason: 'x' },
                ]),
        ).toThrow(/tool/);
        expect(() => new ApprovalPolicy([], { defaultDecision: 'maybe' as never })).toThrow(/default decision/);
    });
});

describe('matchesCommandPattern', () => {
    it('anchors the pattern, spans whitespace and treats ? as one character', () => {
        expect(matchesCommandPattern('git status', 'git status')).toBe(true);
        expect(matchesCommandPattern('git status --short', 'git status')).toBe(false);
        expect(matchesCommandPattern('git status --short', 'git status*')).toBe(true);
        expect(matchesCommandPattern('ls -la', 'ls ?la')).toBe(true);
        expect(matchesCommandPattern('ls -la', 'ls -l')).toBe(false);
        expect(matchesCommandPattern('rm -rf /', 'rm *')).toBe(true);
    });
});
