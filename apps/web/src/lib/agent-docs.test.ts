import { describe, expect, it } from 'vitest';
import { compileHarness, harnessPhaseSchema, harnessSpecSchema } from '@agent-platform/api-contracts';
import { BUILTIN_HARNESSES, agentDocFileName, compareAgentDocs, evaluateCapabilities, generateAgentDoc, renderAgentDocHtml, renderAgentDocMarkdown } from '@/lib/agent-docs';
import type { AgentDocInput } from '@/lib/agent-docs';

const engineer = BUILTIN_HARNESSES[0]!.spec;
const reviewer = BUILTIN_HARNESSES[1]!.spec;

function input(overrides: Partial<AgentDocInput> = {}): AgentDocInput {
    return {
        harness: engineer,
        project: { id: 'acme/app', label: 'Acme app', platformName: 'GitHub' },
        scope: 'github:acme/app',
        generatedAt: '2026-01-02T03:04:05.000Z',
        runtime: {
            name: 'worker-1',
            available: ['shell', 'git', 'mcp'],
            unavailable: [{ name: 'browser', reason: 'no browser in the worker image' }],
        },
        skills: [{ key: 'release-notes', name: 'Release notes', description: 'How to write them.' }],
        mcp: [{ name: 'docs', url: 'https://mcp.example.com', enabled: true }],
        settings: [
            { key: 'agents.autoApprove', group: 'Approvals', label: 'Approved without a person', value: ['budget'], source: 'project' },
            { key: 'web.mode', group: 'Web access', label: 'Web access for agents', value: 'allowlist', source: 'env' },
            { key: 'assistant.model', group: 'Assistant', label: 'Assistant model', value: 'gpt', source: 'default' },
            { key: 'agents.requestableSecrets', group: 'Approvals', label: 'Credentials an agent may ask for', value: ['NPM_TOKEN'], source: 'global' },
        ],
        ...overrides,
    };
}

describe('generateAgentDoc', () => {
    it('documents every built-in harness with phases, abilities and totals', () => {
        for (const builtin of BUILTIN_HARNESSES) {
            const doc = generateAgentDoc(input({ harness: builtin.spec }));
            expect(doc.phases).toHaveLength(builtin.spec.phases.length);
            expect(doc.abilities.length).toBeGreaterThan(0);
            expect(doc.budgets.totals.maxSteps).toBe(compileHarness(builtin.spec).budgets.maxSteps);
            expect(doc.title).toContain(builtin.spec.name);
        }
    });

    it('keeps only agent policy groups and reports their provenance', () => {
        const doc = generateAgentDoc(input());
        expect(doc.policies.map((setting) => setting.key).sort()).toEqual(['agents.autoApprove', 'agents.requestableSecrets', 'web.mode']);
        expect(doc.policies.find((setting) => setting.key === 'web.mode')?.source).toBe('env');
        expect(doc.approvals.autoApprove).toEqual(['budget']);
        expect(doc.approvals.secrets).toEqual(['NPM_TOKEN']);
    });

    it('lists the phase that writes and the phase that waits for a person', () => {
        const doc = generateAgentDoc(input());
        expect(doc.abilities.join('\n')).toMatch(/Can change files in 2 phases: Implement, Verify/);
        expect(doc.abilities.join('\n')).toMatch(/Waits for a person on 1 phase: Implement \(before\)/);
        expect(doc.approvals.phases).toEqual([{ id: 'implement', name: 'Implement', approval: 'before' }]);
    });

    it('does not claim a harness is read-only when it declares no tool allowlist', () => {
        const bare = harnessSpecSchema.parse({ id: 'bare', name: 'Bare', version: '1.0.0', phases: [{ id: 'work', name: 'Work', role: 'implementer' }] });
        const doc = generateAgentDoc(input({ harness: bare }));
        expect(doc.abilities.join('\n')).toContain('Declares no tool allowlist');
        expect(doc.abilities.join('\n')).not.toContain('Changes nothing');
    });

    it('renders skill expectations tied to the runtime limits, with both starter drafts', () => {
        const doc = generateAgentDoc(input());
        const expectations = doc.standards.expectations.join('\n');
        expect(expectations).toContain('first 6000 characters');
        expect(expectations).toContain('30000 bytes');
        expect(doc.standards.agentsMdDraft).toContain('# AGENTS.md');
        expect(doc.standards.agentsMdDraft).toContain('Acme app');
        expect(doc.standards.skillDraft.startsWith('---\nname:')).toBe(true);
        expect(doc.standards.skillDraft).toContain('When to use it');
    });

    it('checks capabilities against the published runtime features only', () => {
        const result = evaluateCapabilities(['shell', 'tool:git_diff', 'browser', 'provider:openai'], {
            name: 'worker-1',
            available: ['shell'],
            unavailable: [{ name: 'browser', reason: 'no browser in the worker image' }],
        });
        expect(result.satisfied).toEqual(['shell']);
        expect(result.missing).toEqual([
            { requirement: 'browser', kind: 'feature', name: 'browser', reason: 'no browser in the worker image' },
        ]);
        expect(result.unverified.map((issue) => issue.requirement)).toEqual(['tool:git_diff', 'provider:openai']);
        expect(result.unverified.every((issue) => issue.unverified)).toBe(true);
    });

    it('says capabilities are unknown when the runtime did not answer', () => {
        const doc = generateAgentDoc(input({ runtime: null }));
        expect(doc.runtime).toBeNull();
        expect(renderAgentDocMarkdown(doc)).toContain('The runtime did not answer');
        expect(renderAgentDocMarkdown(doc)).toContain('`tool:git_diff`');
    });

    it('lists runtime features that are off even when the harness does not require them', () => {
        const markdown = renderAgentDocMarkdown(generateAgentDoc(input()));
        expect(markdown).toContain('### Not available on this runtime');
        expect(markdown).toContain('`browser` — no browser in the worker image');
    });
});

describe('exports', () => {
    it('produces a self-contained Markdown page with every section', () => {
        const markdown = renderAgentDocMarkdown(generateAgentDoc(input()));
        for (const heading of ['What it can do', 'Runtime capabilities', 'Phases', 'Tools', 'Budgets', 'Standards and skills', 'Policies and limits', 'MCP', 'Approvals', 'Done means']) {
            expect(markdown).toContain(`## ${heading}`);
        }
        expect(markdown).toContain('| Harness cap | 110 |');
        expect(markdown).toContain('Run the project’s own checks');
        expect(markdown).not.toContain('Assistant model');
    });

    it('produces escaped, script-free HTML', () => {
        const spec = harnessSpecSchema.parse({ ...engineer, name: '<script>alert(1)</script>' });
        const doc = generateAgentDoc(input({ harness: spec }));
        const html = renderAgentDocHtml(doc);
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).not.toContain('<script>alert(1)</script>');
        expect(html).not.toMatch(/<script\b/);
        expect(html).toContain('<!doctype html>');
    });

    it('names downloads from the scope, harness and version only', () => {
        const doc = generateAgentDoc(input());
        expect(agentDocFileName(doc, 'md')).toBe('github-acme-app-engineer-v1.0.0.md');
        expect(agentDocFileName(doc, 'html')).toBe('github-acme-app-engineer-v1.0.0.html');
    });
});

describe('compareAgentDocs', () => {
    it('reports two identical harnesses as identical', () => {
        const result = compareAgentDocs(engineer, engineer);
        expect(result.identical).toBe(true);
        expect(result.lines).toEqual([]);
    });

    it('describes version, phase, tool, prompt and budget changes in words', () => {
        const changed = harnessSpecSchema.parse({
            ...engineer,
            version: '1.1.0',
            tools: { ...engineer.tools, allow: [...engineer.tools.allow, 'create_issue'], deny: [...engineer.tools.deny, 'shell'] },
            phases: [
                ...engineer.phases.map((phase) => (phase.id === 'verify' ? harnessPhaseSchema.parse({ ...phase, prompt: 'Run the checks, newer wording.', budgets: { ...phase.budgets, maxMinutes: 20 } }) : phase)),
                harnessPhaseSchema.parse({ id: 'publish', name: 'Publish', role: 'publisher', prompt: 'Open the pull request.', tools: { allow: ['git_push'] } }),
            ],
        });
        const result = compareAgentDocs(engineer, changed);
        expect(result.identical).toBe(false);
        const text = result.lines.join('\n');
        expect(text).toContain('Version 1.0.0 → 1.1.0');
        expect(text).toContain('Phase added: publish');
        expect(text).toContain('Tools allowed: create_issue');
        expect(text).toContain('Tools newly denied: shell');
        expect(text).toContain('Prompt changed in phase "verify"');
        expect(text).toContain('Budget phase:verify maxMinutes: 15 → 20');
    });

    it('flags a removed phase and a changed variable', () => {
        const changed = harnessSpecSchema.parse({
            ...reviewer,
            phases: reviewer.phases.filter((phase) => phase.id !== 'gather'),
            variables: [],
        });
        const text = compareAgentDocs(reviewer, changed).lines.join('\n');
        expect(text).toContain('Phase removed: gather');
        expect(text).toContain('Variables removed: pullRequest');
    });
});
