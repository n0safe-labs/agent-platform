import { describe, expect, it } from 'vitest';
import { matchesToolPattern, ToolApprovalPolicy, type ToolApprovalRule } from './tool-approval';

const decide = (rules: ToolApprovalRule[], tool: string) => new ToolApprovalPolicy(rules).decide(tool);

describe('matchesToolPattern', () => {
    it('matches dots, wildcards and case', () => {
        expect(matchesToolPattern('mcp.github.create_issue', 'mcp.*')).toBe(true);
        expect(matchesToolPattern('repo.read', 'repo.rea?')).toBe(true);
        expect(matchesToolPattern('repo.read', 'repo.write')).toBe(false);
        expect(matchesToolPattern('REPO.READ', 'repo.read')).toBe(true);
        expect(matchesToolPattern('repo.read', '  ')).toBe(false);
    });
});

describe('ToolApprovalPolicy', () => {
    it('defaults to none when nothing matches', () => {
        expect(decide([], 'repo.read')).toEqual({ mode: 'none', reason: 'no tool approval rule matched' });
    });

    it('uses the first matching rule and honors priority', () => {
        const rules: ToolApprovalRule[] = [
            { id: 'low', pattern: 'mcp.*', mode: 'before', priority: 1 },
            { id: 'high', pattern: 'mcp.github.*', mode: 'none', priority: 10 },
        ];
        expect(decide(rules, 'mcp.github.create_issue')).toMatchObject({ mode: 'none', ruleId: 'high' });
        expect(decide(rules, 'mcp.linear.create_issue')).toMatchObject({ mode: 'before', ruleId: 'low' });
    });

    it('supports after mode and lists rules in evaluation order', () => {
        const policy = new ToolApprovalPolicy([{ pattern: ['shell.*', 'run_*'], mode: 'after', reason: 'reviewed afterwards' }]);
        expect(policy.decide('run_command')).toMatchObject({ mode: 'after', reason: 'reviewed afterwards' });
        expect(policy.list()[0]).toMatchObject({ mode: 'after' });
    });

    it('refuses malformed rules', () => {
        expect(() => new ToolApprovalPolicy([{ pattern: '', mode: 'none' }])).toThrow(/needs a pattern/);
        expect(() => new ToolApprovalPolicy([{ pattern: '*', mode: 'sometimes' as never }])).toThrow(/invalid mode/);
    });
});
