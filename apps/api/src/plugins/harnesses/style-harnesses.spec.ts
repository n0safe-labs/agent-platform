import { describe, expect, it } from 'vitest';
import { defaultHarness } from './default-harness';
import { claudeCodeStyleHarness, openCodeStyleHarness, vscodeStyleHarness } from './style-harnesses';

const ctx = (config: Record<string, unknown> = {}) => ({ config }) as never;
const input = { jobId: 'j', repositoryFullName: 'acme/app' };

describe('style harnesses', () => {
    it('are valid harness plugins with their own ids, distinct from the default and from the providers', () => {
        const ids = [claudeCodeStyleHarness, openCodeStyleHarness, vscodeStyleHarness].map((harness) => harness.manifest.id);
        expect(ids).toEqual(['claude-code-style', 'opencode-style', 'vscode-style']);
        expect(new Set([...ids, defaultHarness.manifest.id]).size).toBe(4);
        for (const harness of [claudeCodeStyleHarness, openCodeStyleHarness, vscodeStyleHarness]) expect(harness.manifest.kind).toBe('harness');
    });

    it('say they are not the real products', () => {
        expect(claudeCodeStyleHarness.manifest.description).toMatch(/not Claude Code/);
        expect(openCodeStyleHarness.manifest.description).toMatch(/not OpenCode/);
        expect(vscodeStyleHarness.manifest.description).toMatch(/not VS Code/);
    });

    it('name the tools of their own style in the prompt, and keep the platform rules', async () => {
        const claude = await claudeCodeStyleHarness.systemPrompt(ctx(), input as never);
        expect(claude).toContain('TodoWrite');
        expect(claude).toContain('Grep');
        expect(claude).not.toContain('replace_in_file');
        const code = await vscodeStyleHarness.systemPrompt(ctx(), input as never);
        expect(code).toContain('replace_string_in_file');
        expect(code).toContain('run_in_terminal');
        for (const prompt of [claude, code, await openCodeStyleHarness.systemPrompt(ctx(), input as never)]) {
            expect(prompt).toContain('Do not run git commit');
            expect(prompt).toContain('request_access');
            expect(prompt).toContain('request_information');
            expect(prompt).toContain('/workspace/.scope');
        }
    });

    it('appends operator instructions', async () => {
        expect(await claudeCodeStyleHarness.systemPrompt(ctx({ instructions: 'Use pnpm.' }), input as never)).toContain('Additional instructions from the operator:\nUse pnpm.');
    });

    it('asks for its own tool style, and only OpenCode has a read-only plan mode', async () => {
        expect(await claudeCodeStyleHarness.profile?.(ctx(), input as never)).toEqual({ toolStyle: 'claude' });
        expect(await vscodeStyleHarness.profile?.(ctx(), input as never)).toEqual({ toolStyle: 'vscode' });
        expect(await openCodeStyleHarness.profile?.(ctx({ mode: 'build' }), input as never)).toEqual({ toolStyle: 'opencode' });
        const plan = await openCodeStyleHarness.profile?.(ctx({ mode: 'plan' }), input as never);
        expect(plan?.toolStyle).toBe('opencode');
        expect(plan?.tools).toBeDefined();
        for (const changing of ['write_file', 'replace_in_file', 'delete_file', 'move_file', 'run_command']) expect(plan?.tools).not.toContain(changing);
        expect(await openCodeStyleHarness.systemPrompt(ctx({ mode: 'plan' }), input as never)).toContain('PLAN mode');
        expect(await openCodeStyleHarness.systemPrompt(ctx({ mode: 'build' }), input as never)).toContain('BUILD mode');
        // A harness without a plan mode ignores the setting.
        expect(await claudeCodeStyleHarness.profile?.(ctx({ mode: 'plan' }), input as never)).toEqual({ toolStyle: 'claude' });
    });
});
