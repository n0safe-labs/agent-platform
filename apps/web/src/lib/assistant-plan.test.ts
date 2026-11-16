import { describe, expect, it } from 'vitest';
import { MAX_PLAN_STEPS, editPlanStep, planApprovalMessage, planCounts, planFromContent, planToText, stripPlan, validatePlan } from './assistant-plan';

const planJson = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
        title: 'Ship the fix',
        steps: [
            { title: 'Read the failing test', detail: 'Find where the checkout breaks' },
            { title: 'Trace the token expiry', subAgent: true },
        ],
        ...overrides,
    });

describe('plan parsing', () => {
    it('reads a fenced plan out of a normal answer and strips only the block', () => {
        const content = `Here is what I would do.\n\n\`\`\`plan\n${planJson()}\n\`\`\`\n\nApprove it when it looks right.`;
        const { plan, error } = planFromContent(content);
        expect(error).toBeNull();
        expect(plan?.title).toBe('Ship the fix');
        expect(plan?.steps.map((step) => step.id)).toEqual(['step-1', 'step-2']);
        expect(plan?.steps[1]).toMatchObject({ title: 'Trace the token expiry', subAgent: true, detail: '' });
        expect(stripPlan(content)).toBe('Here is what I would do.\n\nApprove it when it looks right.');
    });

    it('treats no block as no plan, and a broken block as an error', () => {
        expect(planFromContent('Just words.')).toEqual({ plan: null, error: null });
        expect(planFromContent('```plan\n{not json}\n```')).toEqual({ plan: null, error: 'The plan is not valid JSON.' });
    });

    it('rejects an empty plan, a plan that is too long, and a title that is missing', () => {
        expect(planFromContent(`\`\`\`plan\n${planJson({ steps: [] })}\n\`\`\``).error).toContain('at least one step');
        expect(planFromContent(`\`\`\`plan\n${planJson({ steps: Array.from({ length: MAX_PLAN_STEPS + 1 }, (_, index) => ({ title: `Step ${index}` })) })}\n\`\`\``).error).toContain(String(MAX_PLAN_STEPS));
        expect(planFromContent(`\`\`\`plan\n${planJson({ title: ' ' })}\n\`\`\``).error).toContain('title');
    });

    it('validates a hand-edited plan and counts its sub-agents', () => {
        const parsed = planFromContent(`\`\`\`plan\n${planJson()}\n\`\`\``).plan!;
        const edited = editPlanStep(parsed, 'step-2', { title: 'Trace the refresh flow', subAgent: false });
        expect(edited.steps[1]?.title).toBe('Trace the refresh flow');
        expect(planCounts(edited)).toEqual({ steps: 2, subAgents: 0 });
        expect(validatePlan(edited)).toMatchObject({ ok: true });
        expect(validatePlan({ title: 'x', steps: [{ title: 'ab' }] })).toMatchObject({ ok: false, errors: [expect.stringContaining('3 characters')] });
    });

    it('builds the numbered text and the message that starts execution', () => {
        const plan = planFromContent(`\`\`\`plan\n${planJson()}\n\`\`\``).plan!;
        expect(planToText(plan)).toBe('Plan: Ship the fix\n1. Read the failing test — Find where the checkout breaks\n2. Trace the token expiry [start a sub-agent]');
        const message = planApprovalMessage(plan);
        expect(message).toContain('Execute the approved plan below');
        expect(message).toContain('2. Trace the token expiry [start a sub-agent]');
    });
});
