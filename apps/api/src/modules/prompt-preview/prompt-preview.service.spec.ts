import { describe, expect, it } from 'vitest';
import { PromptPreviewService } from './prompt-preview.service';
import { DEFAULT_PROMPT_SECTIONS, estimateTokens } from './prompt-preview.logic';

const job = {
    id: 'job-1',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    codePlugin: 'github',
    repositoryFullName: 'acme/app',
    issueNumber: 3,
    issueTitle: 'Login is slow',
    issueBody: 'It takes ten seconds.',
    triggerRequest: '',
    baseRef: 'main',
    role: 'issue_solver',
};

const config = { instructions: '', toolPreset: 'full', effort: 'auto', autonomy: 'interactive' };

function setup(over: { toggles?: Partial<typeof DEFAULT_PROMPT_SECTIONS>; config?: Record<string, unknown>; memories?: unknown[]; knowledge?: unknown[] } = {}) {
    const toggles = { ...DEFAULT_PROMPT_SECTIONS, ...over.toggles };
    const service = new PromptPreviewService(
        { findById: async () => job } as never,
        { findByScope: async () => ({ ...config, ...over.config }) } as never,
        {
            retrieveRanked: async () => ({
                rows: over.memories ?? [{ id: 'm1', kind: 'fact', title: 'Login retries', body: 'Back off exponentially.', scope: 'github:acme/app', pinned: true }],
                omitted: 0,
                note: '',
            }),
        } as never,
        { scopesFor: () => ['global', 'github:acme/app'], search: async () => over.knowledge ?? [{ title: 'Auth runbook', sourceName: 'Team', url: null, score: 0.8, snippet: 'login retry' }] } as never,
        { forJob: async () => [] } as never,
        { forJob: async () => [{ extension: 'lint', text: 'Run lint.' }] } as never,
        { forScope: async () => toggles } as never,
    );
    return service;
}

describe('PromptPreviewService', () => {
    it('returns the exact prompt, its sections, tools and a token estimate', async () => {
        const preview = await setup().forJob('job-1');
        expect(preview.repository).toBe('acme/app');
        expect(preview.prompt).toContain('Repository: acme/app');
        expect(preview.prompt).toContain('Login is slow');
        expect(preview.sections.map((section) => section.label)).toContain('Shared context');
        expect(preview.sections.map((section) => section.label)).toContain('From installed extensions');
        expect(preview.tokenEstimate).toBe(estimateTokens(preview.prompt));
        expect(preview.budgets.totalTokens).toBe(preview.tokenEstimate);
        expect(preview.tools.some((tool) => tool.name === 'read_file' && tool.offered)).toBe(true);
    });

    it('redacts secret-shaped text instead of returning it', async () => {
        const preview = await setup().forJob('job-1');
        const leaked = await setup({ config: { instructions: 'Use key ghp_abcdefghijklmnopqrstuvwxyz012345.' } }).forJob('job-1');
        expect(preview.redacted).toBe(false);
        expect(leaked.redacted).toBe(true);
        expect(leaked.prompt).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz012345');
        expect(leaked.prompt).toContain('[redacted]');
    });

    it('skips switched-off sections and says so in the prompt and the section list', async () => {
        const preview = await setup({ toggles: { memory: false, knowledge: false, environments: false, extensions: false } }).forJob('job-1');
        expect(preview.prompt).toContain('## Sections switched off for this project');
        expect(preview.prompt).not.toContain('## Shared context');
        expect(preview.prompt).not.toContain('Run lint.');
        expect(preview.prompt).not.toContain('## Knowledge and extra tools');
        const off = preview.sections.filter((section) => !section.included);
        expect(off.map((section) => section.id)).toEqual(['off-memory', 'off-knowledge', 'off-environments', 'off-extensions']);
        expect(preview.tools.filter((tool) => tool.source === 'platform').every((tool) => !tool.offered)).toBe(true);
    });

    it('warns when one section is oversized for the prompt budget', async () => {
        const preview = await setup({ config: { instructions: 'a rule that takes room. '.repeat(600) } }).forJob('job-1');
        expect(preview.warnings.some((warning) => warning.section === 'Project instructions (from the operator)')).toBe(true);
        expect(preview.warnings.every((warning) => warning.tokens > 1500)).toBe(true);
    });

    it('builds from explicit inputs without a job', async () => {
        const preview = await setup().preview({ repositoryFullName: 'acme/app', issueNumber: 0, issueTitle: 'A task', repositoryInstructions: 'Follow CONTRIBUTING.md.' });
        expect(preview.jobId).toBeNull();
        expect(preview.prompt).toContain('Follow CONTRIBUTING.md.');
        expect(preview.sections.map((section) => section.label)).toContain('Repository instructions');
        expect(preview.memory).toEqual([]);
    });
});
