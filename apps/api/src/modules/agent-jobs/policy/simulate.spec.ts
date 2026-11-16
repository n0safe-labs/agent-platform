import { describe, expect, it } from 'vitest';
import { policyFromConfig, type EffectivePolicy } from './policy';
import { simulatePolicy } from './simulate';

const policy = (patch: Partial<EffectivePolicy> = {}): EffectivePolicy => ({
    ...policyFromConfig({ enabled: true, roles: ['issue_solver', 'code_reviewer', 'issue_triage'] }),
    ...patch,
});

describe('simulatePolicy', () => {
    it('allows a plain job and says no rule refused it', () => {
        const result = simulatePolicy(policy(), { kind: 'issue', labels: ['bug'], trigger: 'mention' });
        expect(result).toMatchObject({ decision: 'allow', rule: null });
        expect(result.checks.at(-1)).toMatchObject({ rule: 'approval', ok: true });
    });

    it('refuses a disabled policy with the rule that fired', () => {
        const result = simulatePolicy(policy({ enabled: false }), { kind: 'issue' });
        expect(result).toMatchObject({ decision: 'deny', rule: 'disabled' });
    });

    it('reports the label, kind, trigger and role rules in order', () => {
        expect(simulatePolicy(policy({ blockLabels: ['hold'] }), { kind: 'issue', labels: ['HOLD'] })).toMatchObject({ decision: 'deny', rule: 'blocked-label' });
        expect(simulatePolicy(policy({ targetKinds: ['issue'] }), { kind: 'pull_request' })).toMatchObject({ rule: 'kind' });
        expect(simulatePolicy(policy({ allowLabel: false }), { kind: 'issue', trigger: 'label' })).toMatchObject({ rule: 'trigger' });
        expect(simulatePolicy(policy({ roles: ['issue_solver'] }), { kind: 'issue', role: 'code_reviewer' })).toMatchObject({ rule: 'role' });
    });

    it('refuses providers, paths, tools, hosts and capability kinds the policy narrows', () => {
        expect(simulatePolicy(policy({ allowedProviders: ['copilotcli'] }), { kind: 'issue', provider: 'other' })).toMatchObject({ rule: 'provider' });
        expect(simulatePolicy(policy({ blockedPaths: ['secrets/**'] }), { kind: 'issue', paths: ['secrets/key'] })).toMatchObject({ rule: 'blocked-path' });
        expect(simulatePolicy(policy({ allowedPaths: ['docs/**'] }), { kind: 'issue', paths: ['src/index.ts'] })).toMatchObject({ rule: 'allowed-path' });
        expect(simulatePolicy(policy({ blockedTools: ['run_command'] }), { kind: 'issue', tools: ['run_command'] })).toMatchObject({ rule: 'blocked-tool' });
        expect(simulatePolicy(policy({ allowedTools: ['read_file'] }), { kind: 'issue', tools: ['run_command'] })).toMatchObject({ rule: 'allowed-tool' });
        expect(simulatePolicy(policy({ allowedWebHosts: ['pypi.org'] }), { kind: 'issue', webHosts: ['evil.test'] })).toMatchObject({ rule: 'allowed-web-host' });
        expect(simulatePolicy(policy({ allowedCapabilities: ['budget'] }), { kind: 'issue', capabilities: ['secret'] })).toMatchObject({ rule: 'allowed-capability' });
    });

    it('refuses reached limits and an exhausted budget', () => {
        expect(simulatePolicy(policy({ dailyJobLimit: 5 }), { kind: 'issue', dailyUsed: 5 })).toMatchObject({ rule: 'daily-limit' });
        expect(simulatePolicy(policy({ monthlyJobLimit: 10 }), { kind: 'issue', monthlyUsed: 11 })).toMatchObject({ rule: 'monthly-limit' });
        expect(simulatePolicy(policy(), { kind: 'issue', budgetBlocked: true })).toMatchObject({ rule: 'budget' });
    });

    it('turns a tool-level before/after decision into needs-approval or allow', () => {
        expect(simulatePolicy(policy(), { kind: 'issue', approval: 'before' })).toMatchObject({ decision: 'needs-approval', rule: 'approval' });
        expect(simulatePolicy(policy(), { kind: 'issue', approval: 'after' })).toMatchObject({ decision: 'allow', rule: 'approval' });
    });
});
