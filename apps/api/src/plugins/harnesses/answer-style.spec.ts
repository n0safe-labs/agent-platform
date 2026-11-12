import { describe, expect, it } from 'vitest';
import { baselinePrompt, DEFAULT_SYSTEM_PROMPT, defaultHarness } from './default-harness';
import { pictureRules, summaryRule } from './answer-style';
import { claudeCodeStyleHarness } from './style-harnesses';

const ctx = (config: Record<string, unknown> = {}) => ({ config }) as never;
const input = { jobId: 'j', repositoryFullName: 'acme/app' };

describe('summaryRule', () => {
    it('defaults to an answer that fits the task, with no empty headings and no padding', () => {
        const rule = summaryRule(undefined);
        expect(rule).toContain('in proportion to the task');
        expect(rule).toContain('only when each has something to say');
        expect(rule).toContain('Never restate the ticket');
        expect(summaryRule('adaptive')).toBe(rule);
        expect(summaryRule('something-unknown')).toBe(rule);
    });

    it('still offers the fixed shapes when an operator asks for them', () => {
        expect(summaryRule('structured')).toContain('## What changed');
        expect(summaryRule('brief')).toContain('at most five short lines');
        expect(summaryRule('detailed')).toContain('reason for each non-obvious decision');
    });
});

describe('pictureRules', () => {
    it('says most answers need no visual, and that several are fine when each shows something different', () => {
        const rules = pictureRules();
        expect(rules).toContain('Most answers need none');
        expect(rules).toContain('never gets a diagram or a demo');
        expect(rules).toContain('each shows something different');
        expect(rules).toContain('comments you post and for pull request text');
        expect(rules).not.toContain('exactly one');
    });

    it('offers only what is allowed, and nothing when neither is', () => {
        expect(pictureRules({ diagrams: true, htmlApps: false })).toContain('mermaid');
        expect(pictureRules({ diagrams: true, htmlApps: false })).not.toContain('fenced html');
        expect(pictureRules({ diagrams: false, htmlApps: true })).toContain('fenced html');
        expect(pictureRules({ diagrams: false, htmlApps: true })).not.toContain('mermaid');
        expect(pictureRules({ diagrams: false, htmlApps: false })).toBe('');
    });
});

describe('harness prompts', () => {
    it('the baseline and the default harness use the same rules', async () => {
        expect(DEFAULT_SYSTEM_PROMPT).toBe(baselinePrompt());
        expect(DEFAULT_SYSTEM_PROMPT).toContain('Visuals, only when they earn their place');
        expect(await defaultHarness.systemPrompt(ctx())).toContain('in proportion to the task');
    });

    it('switching both visuals off removes the section from every harness', async () => {
        const off = { diagrams: false, htmlApps: false };
        expect(await defaultHarness.systemPrompt(ctx(off))).not.toContain('Visuals, only when');
        expect(await claudeCodeStyleHarness.systemPrompt(ctx(off), input as never)).not.toContain('Visuals, only when');
        expect(await claudeCodeStyleHarness.systemPrompt(ctx(), input as never)).toContain('Visuals, only when they earn their place');
    });
});
