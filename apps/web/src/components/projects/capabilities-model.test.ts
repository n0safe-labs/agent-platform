import { describe, expect, it } from 'vitest';
import type { Draft } from '@/components/projects/types';
import {
    agentsTemplate,
    actorAllowed,
    capabilityMatrix,
    GUIDELINE_FILES,
    GUIDELINES_MAX_CHARS,
    isCommand,
    matchedHandles,
    mcpUsage,
    parseMentions,
    runtimePreview,
    simulatePolicy,
    SKILL_MAX_BYTES,
    SKILL_ROOTS,
    testTrigger,
    type TriggerConfig,
} from './capabilities-model';

function draft(overrides: Partial<Draft> = {}): Draft {
    return {
        enabled: true,
        codeMode: 'self',
        codePlugin: 'github',
        codeRepository: '',
        codeBranch: '',
        roles: ['issue_solver'],
        kinds: ['issue', 'pull_request'],
        allowMention: true,
        allowLabel: true,
        allowAssignment: true,
        onOpened: false,
        autoReview: false,
        followReplies: false,
        commentCommand: '',
        actorMode: 'trusted',
        actors: [],
        requireLabels: [],
        blockLabels: [],
        followUp: 'status',
        provider: 'copilot-cli',
        model: null,
        harness: '',
        harnessDocument: '',
        harnessDocumentVersion: null,
        allowedProviders: [],
        allowedModels: [],
        concurrency: 1,
        daily: 0,
        monthly: 0,
        timeout: 900,
        size: 'small',
        pids: 512,
        allowedPaths: [],
        blockedPaths: [],
        publishPr: true,
        createIssues: false,
        subAgents: false,
        maxSubAgents: 2,
        instructions: 'Use the existing patterns.',
        allowAccessRequests: false,
        autonomy: 'interactive',
        maxSteps: 60,
        toolPreset: 'full',
        effort: 'auto',
        mcpServers: {},
        ...overrides,
    };
}

const servers = [
    { name: 'github', enabled: true },
    { name: 'linear', enabled: false },
    { name: 'sentry', enabled: true },
];

const triggerConfig: TriggerConfig = {
    triggerLabel: 'agent-ready',
    mentionHandles: ['@helper'],
    reviewLabel: 'agent-review',
    botAssignee: true,
};

const row = (draftValue: Draft, key: string, context = {}) => capabilityMatrix(draftValue, context).find((entry) => entry.key === key);

describe('mcpUsage', () => {
    it('uses every globally enabled server until the project names its own', () => {
        expect(mcpUsage(draft(), servers)).toMatchObject({ selected: false, names: ['github', 'sentry'], total: 3 });
    });

    it('narrows to the project list, where a named server runs unless switched off', () => {
        const value = draft({ mcpServers: { github: { enabled: false }, sentry: {}, unknown: { enabled: true, headers: { Authorization: 'x' } } } });
        expect(mcpUsage(value, servers)).toMatchObject({ selected: true, names: ['sentry', 'unknown'], headers: 1 });
        expect(mcpUsage(value, servers).names).not.toContain('github');
    });

    it('counts no servers when the project enables none', () => {
        expect(mcpUsage(draft({ mcpServers: { sentry: { enabled: false } } }), servers).names).toEqual([]);
    });

    it('ignores headers on a server the project switched off', () => {
        expect(mcpUsage(draft({ mcpServers: { sentry: { enabled: false, headers: { 'X-Token': 'x' } }, github: { headers: { 'X-Tenant': 'acme' } } } }), servers).headers).toBe(1);
    });
});

describe('capabilityMatrix', () => {
    it('reads the draft: roles, target kinds, limits and sub-agents', () => {
        const value = draft({ roles: ['code_reviewer'], kinds: ['pull_request'], daily: 10, monthly: 100, createIssues: true, subAgents: true, maxSubAgents: 3 });
        expect(row(value, 'roles')).toMatchObject({ value: 'Review pull requests', level: 'safe' });
        expect(row(value, 'kinds')?.value).toBe('Pull requests');
        expect(row(value, 'limits')?.value).toContain('10/day');
        expect(row(value, 'limits')?.level).toBe('safe');
        expect(row(value, 'sub-agents')).toMatchObject({ value: 'Up to 3 per job', level: 'caution' });
    });

    it('marks a write role and an uncapped budget as caution', () => {
        expect(row(draft(), 'roles')?.level).toBe('caution');
        expect(row(draft(), 'limits')?.level).toBe('caution');
    });

    it('describes MCP usage in all three states', () => {
        expect(row(draft(), 'mcp')?.value).toBe('Not checked');
        expect(row(draft(), 'mcp', { mcpServers: servers })?.value).toBe('All 2 globally enabled');
        expect(row(draft(), 'mcp', { mcpServers: servers })?.level).toBe('caution');
        expect(row(draft({ mcpServers: { sentry: {} } }), 'mcp', { mcpServers: servers })?.value).toBe('1 enabled');
        expect(row(draft({ mcpServers: { sentry: { enabled: false } } }), 'mcp', { mcpServers: servers })?.value).toBe('None enabled');
        expect(row(draft(), 'mcp', { mcpServers: [{ name: 'off', enabled: false }] })?.value).toBe('None enabled globally');
    });

    it('shows the read-only toolbox as safe and the shell as caution', () => {
        expect(row(draft({ toolPreset: 'read-only' }), 'toolbox')).toMatchObject({ level: 'safe' });
        expect(row(draft({ toolPreset: 'no-shell' }), 'toolbox')?.value).toBe('No shell (files only)');
        expect(row(draft(), 'toolbox')?.level).toBe('caution');
    });

    it('warns when instructions are empty', () => {
        expect(row(draft({ instructions: '  ' }), 'instructions')).toMatchObject({ value: 'Empty', level: 'caution' });
    });
});

describe('runtimePreview', () => {
    it('summarises the runtime and what the toolbox unlocks', () => {
        const preview = runtimePreview(draft(), {
            providerName: 'Copilot CLI',
            harnessName: 'Default harness',
            runtime: 'native-agent',
            webMode: 'allowlist',
            mcpServers: servers,
        });
        expect(preview).toMatchObject({
            runtime: 'native-agent',
            provider: 'Copilot CLI (copilot-cli)',
            model: 'Provider default',
            harness: 'Default harness',
        });
        const capability = (key: string) => preview.capabilities.find((entry) => entry.key === key);
        expect(capability('files')?.on).toBe(true);
        expect(capability('shell')?.on).toBe(true);
        expect(capability('browser')?.on).toBe(true);
        expect(capability('mcp')?.detail).toBe('github, sentry');
        expect(capability('subAgents')?.on).toBe(false);
        expect(preview.warnings).toEqual([]);
    });

    it('turns the shell and browser off when the presets say so', () => {
        const preview = runtimePreview(draft({ toolPreset: 'no-shell' }), { webMode: 'off' });
        expect(preview.capabilities.find((entry) => entry.key === 'shell')?.on).toBe(false);
        expect(preview.capabilities.find((entry) => entry.key === 'files')?.on).toBe(true);
        expect(preview.capabilities.find((entry) => entry.key === 'browser')?.on).toBe(false);
    });

    it('flags read-only against a role that writes', () => {
        const codes = runtimePreview(draft({ toolPreset: 'read-only', publishPr: false })).warnings.map((warning) => warning.code);
        expect(codes).toContain('read-only-writes');
        expect(codes).not.toContain('read-only-pr');
    });

    it('flags read-only against a requested pull request when nothing writes', () => {
        const codes = runtimePreview(draft({ toolPreset: 'read-only', roles: ['code_reviewer'] })).warnings.map((warning) => warning.code);
        expect(codes).toContain('read-only-pr');
        expect(codes).not.toContain('read-only-writes');
    });

    it('flags the autonomous combinations', () => {
        const autonomous = draft({ autonomy: 'autonomous', allowAccessRequests: true });
        expect(runtimePreview(autonomous).warnings.map((warning) => warning.code)).toEqual(
            expect.arrayContaining(['autonomous-shell', 'autonomous-access']),
        );
        expect(runtimePreview(autonomous, { webMode: 'public' }).warnings.map((warning) => warning.code)).toContain('web-public-autonomous');
    });

    it('flags AI choices the policy would refuse', () => {
        const codes = (value: Draft) => runtimePreview(value).warnings.map((warning) => warning.code);
        expect(codes(draft({ allowedModels: ['gpt-5'], model: null }))).toContain('model-required');
        expect(codes(draft({ allowedProviders: ['other'], provider: 'copilot-cli' }))).toContain('provider-not-allowed');
        expect(codes(draft({ allowedModels: ['gpt-5'], model: 'gpt-5' }))).not.toContain('model-required');
    });

    it('flags a project whose MCP list enables nothing', () => {
        const codes = runtimePreview(draft({ mcpServers: { sentry: { enabled: false } } }), { mcpServers: servers }).warnings.map((warning) => warning.code);
        expect(codes).toContain('mcp-none');
    });

    it('flags sub-agents without follow-up issues and a disabled project', () => {
        const codes = runtimePreview(draft({ subAgents: true, createIssues: false, enabled: false })).warnings.map((warning) => warning.code);
        expect(codes).toEqual(expect.arrayContaining(['sub-agents-without-issues', 'disabled']));
    });
});

describe('simulatePolicy', () => {
    it('allows an ordinary issue from a trusted actor and names the deciding rule', () => {
        const result = simulatePolicy(draft(), { actorKind: 'trusted', actorName: 'alice', kind: 'issue', labels: [], trigger: 'mention' });
        expect(result.allowed).toBe(true);
        expect(result.decidingRule).toBe('All checks pass');
        expect(result.role).toBe('issue_solver');
        expect(result.steps.every((step) => step.ok)).toBe(true);
    });

    it('refuses a disabled project and points at the first failing rule', () => {
        const result = simulatePolicy(draft({ enabled: false }), { actorKind: 'trusted', kind: 'issue', labels: [], trigger: 'mention' });
        expect(result).toMatchObject({ allowed: false, decidingRule: 'Enabled' });
        expect(result.reason).toContain('turned off');
    });

    it('applies the kind, trigger and label rules in the API order', () => {
        const noPr = simulatePolicy(draft({ kinds: ['issue'] }), { actorKind: 'trusted', kind: 'pull_request', labels: [], trigger: 'mention' });
        expect(noPr.decidingRule).toBe('Target kind');
        const noMention = simulatePolicy(draft({ allowMention: false }), { actorKind: 'trusted', kind: 'issue', labels: [], trigger: 'mention' });
        expect(noMention.decidingRule).toBe('Trigger');
        const blocked = simulatePolicy(draft({ blockLabels: ['wontfix'] }), { actorKind: 'trusted', kind: 'issue', labels: ['WontFix'], trigger: 'mention' });
        expect(blocked.decidingRule).toBe('Blocked labels');
        const missing = simulatePolicy(draft({ requireLabels: ['ready'] }), { actorKind: 'trusted', kind: 'issue', labels: ['bug'], trigger: 'mention' });
        expect(missing.decidingRule).toBe('Required labels');
    });

    it('checks the role against the kind and the enabled roles', () => {
        const wrongRole = simulatePolicy(draft(), { actorKind: 'trusted', kind: 'pull_request', labels: [], trigger: 'mention', role: 'issue_solver' });
        expect(wrongRole.decidingRule).toBe('Role');
        const disabledRole = simulatePolicy(draft({ roles: ['code_reviewer'] }), { actorKind: 'trusted', kind: 'issue', labels: [], trigger: 'mention', role: 'issue_solver' });
        expect(disabledRole.decidingRule).toBe('Role');
        const triage = simulatePolicy(draft(), { actorKind: 'trusted', kind: 'issue', labels: ['agent-review'], trigger: 'label' });
        expect(triage.role).toBe('issue_triage');
    });

    it('checks the provider and the model', () => {
        const provider = simulatePolicy(draft({ allowedProviders: ['other'] }), { actorKind: 'trusted', kind: 'issue', labels: [], trigger: 'mention' });
        expect(provider.decidingRule).toBe('AI provider');
        const model = simulatePolicy(draft({ allowedModels: ['gpt-5'], model: null }), { actorKind: 'trusted', kind: 'issue', labels: [], trigger: 'mention' });
        expect(model.decidingRule).toBe('AI provider');
    });

    it('trusts owners and members but not strangers when the mode is trusted', () => {
        expect(actorAllowed(draft(), 'trusted').ok).toBe(true);
        expect(actorAllowed(draft(), 'stranger').ok).toBe(false);
        const result = simulatePolicy(draft(), { actorKind: 'stranger', kind: 'issue', labels: [], trigger: 'label' });
        expect(result).toMatchObject({ allowed: false, decidingRule: 'Actor' });
    });

    it('requires the listed person when the project lists people', () => {
        const listed = draft({ actorMode: 'listed', actors: ['Alice'] });
        expect(actorAllowed(listed, 'trusted', 'alice').ok).toBe(true);
        expect(actorAllowed(listed, 'trusted', 'bob').ok).toBe(false);
        expect(actorAllowed(listed, 'listed', '').ok).toBe(false);
    });

    it('lets a manual run through the actor rule but not the rest', () => {
        const allowed = simulatePolicy(draft({ actorMode: 'listed', actors: [] }), { actorKind: 'stranger', kind: 'issue', labels: [], trigger: 'manual' });
        expect(allowed.allowed).toBe(true);
        const stopped = simulatePolicy(draft({ actorMode: 'listed', actors: [], enabled: false }), { actorKind: 'stranger', kind: 'issue', labels: [], trigger: 'manual' });
        expect(stopped.decidingRule).toBe('Enabled');
    });

    it('requires followReplies for a reply', () => {
        expect(simulatePolicy(draft(), { actorKind: 'trusted', kind: 'issue', labels: [], trigger: 'reply' }).decidingRule).toBe('Trigger');
        expect(simulatePolicy(draft({ followReplies: true }), { actorKind: 'trusted', kind: 'issue', labels: [], trigger: 'reply' }).allowed).toBe(true);
    });
});

describe('mention and command parsing', () => {
    it('parses handles like the API and matches boundaries', () => {
        expect(parseMentions('hi @Helper and @helper-bot')).toEqual(['@helper', '@helper-bot']);
        expect(matchedHandles('hey @helper, look', ['helper'])).toEqual(['@helper']);
        expect(matchedHandles('hey @helper2', ['@helper'])).toEqual([]);
        expect(matchedHandles('email me@helper', ['@helper'])).toEqual(['@helper']);
        expect(matchedHandles('no mentions', [])).toEqual([]);
    });

    it('accepts a command only as a whole first word', () => {
        expect(isCommand('/agent run this', '/agent run')).toBe(true);
        expect(isCommand('/AGENT RUN this', '/agent run')).toBe(true);
        expect(isCommand('/agent running', '/agent run')).toBe(false);
        expect(isCommand('please /agent run', '/agent run')).toBe(false);
        expect(isCommand('anything', '')).toBe(false);
    });
});

describe('testTrigger', () => {
    const base = { actorName: 'alice', labels: [], appliedLabel: '', text: '', assignedToBot: false };

    it('gives a mention precedence and creates the solver role', () => {
        const result = testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issue_comment.created', text: 'hi @helper please fix' });
        expect(result).toMatchObject({ fired: true, trigger: 'mention', role: 'issue_solver', kind: 'issue', autonomy: 'interactive' });
        expect(result.policy?.allowed).toBe(true);
    });

    it('refuses a mention from an unauthorized actor', () => {
        const result = testTrigger(draft(), triggerConfig, { ...base, actorKind: 'stranger', event: 'issues.opened', text: '@helper fix this' });
        expect(result.fired).toBe(false);
        expect(result.reason).toContain('refused');
    });

    it('requires a linked assignee and the assignment target', () => {
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.assigned', assignedToBot: true }).trigger).toBe('assigned');
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.assigned', assignedToBot: false }).fired).toBe(false);
        expect(
            testTrigger(draft(), { ...triggerConfig, botAssignee: false }, { ...base, actorKind: 'trusted', event: 'issues.assigned', assignedToBot: true }).fired,
        ).toBe(false);
    });

    it('routes the trigger label to solving and the review label to triage', () => {
        const solving = testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.labeled', appliedLabel: 'agent-ready' });
        expect(solving).toMatchObject({ fired: true, trigger: 'issue_label', role: 'issue_solver' });
        const triage = testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.labeled', appliedLabel: 'agent-review' });
        expect(triage).toMatchObject({ fired: true, role: 'issue_triage' });
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.labeled', appliedLabel: 'bug' }).fired).toBe(false);
    });

    it('only starts on new issues when the switch is on', () => {
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.opened' }).fired).toBe(false);
        expect(testTrigger(draft({ onOpened: true }), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.opened' }).trigger).toBe('issue_opened');
    });

    it('only reviews new pull requests when automatic review is on', () => {
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'pull_request.opened' }).fired).toBe(false);
        const result = testTrigger(draft({ autoReview: true, roles: ['code_reviewer'] }), triggerConfig, { ...base, actorKind: 'trusted', event: 'pull_request.opened' });
        expect(result).toMatchObject({ fired: true, trigger: 'pull_request', role: 'code_reviewer', kind: 'pull_request' });
        expect(result.policy?.allowed).toBe(true);
    });

    it('starts on the comment command for an authorized actor', () => {
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issue_comment.created', text: '/agent run' }).trigger).toBe('issue_comment');
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'stranger', event: 'issue_comment.created', text: '/agent run' }).fired).toBe(false);
        expect(testTrigger(draft(), triggerConfig, { ...base, actorKind: 'trusted', event: 'issue_comment.created', text: 'hello' }).fired).toBe(false);
    });

    it('does nothing when the project is off', () => {
        const result = testTrigger(draft({ enabled: false }), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.labeled', appliedLabel: 'agent-ready' });
        expect(result.fired).toBe(false);
        expect(result.reason).toContain('turned off');
    });

    it('surfaces the policy refusal after the trigger fires', () => {
        const result = testTrigger(draft({ roles: ['code_reviewer'] }), triggerConfig, { ...base, actorKind: 'trusted', event: 'issues.labeled', appliedLabel: 'agent-ready' });
        expect(result.fired).toBe(true);
        expect(result.policy).toMatchObject({ allowed: false, decidingRule: 'Role' });
    });
});

describe('standards', () => {
    it('lists the files and roots the native agent actually reads', () => {
        expect(GUIDELINE_FILES).toEqual(['AGENTS.md', 'AGENT.md', 'CLAUDE.md', 'CONTRIBUTING.md', '.github/CONTRIBUTING.md']);
        expect(SKILL_ROOTS).toEqual(['.agents/skills', '.claude/skills', 'skills']);
        expect(GUIDELINES_MAX_CHARS).toBe(6000);
        expect(SKILL_MAX_BYTES).toBe(30_000);
    });

    it('builds a copyable AGENTS.md starter naming the project', () => {
        const template = agentsTemplate({ id: 'acme/api', label: 'Acme API', platformName: 'GitHub' });
        expect(template).toContain('# AGENTS.md');
        expect(template).toContain('acme/api');
        expect(template).toContain('## Commands');
        expect(template).toContain('## Before you finish');
    });
});
