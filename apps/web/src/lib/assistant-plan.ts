/** Plan mode: the numbered plan the assistant proposes, and the message that turns an approved plan into work. Pure, plus storage. */

import { z } from 'zod';

export const MAX_PLAN_STEPS = 12;

const planStepSchema = z.object({
    title: z.string().trim().min(3, 'Give every step a title of at least 3 characters.').max(200),
    detail: z.string().trim().max(600).optional().default(''),
    subAgent: z.boolean().optional().default(false),
});

export const agentPlanSchema = z.object({
    title: z.string().trim().min(1, 'The plan needs a title.').max(120),
    steps: z.array(planStepSchema).min(1, 'The plan needs at least one step.').max(MAX_PLAN_STEPS, `Keep the plan to ${MAX_PLAN_STEPS} steps or fewer.`),
});

export interface PlanStep {
    id: string;
    title: string;
    detail: string;
    subAgent: boolean;
}

export interface AgentPlan {
    title: string;
    steps: PlanStep[];
}

const FENCE = /```plan\s*([\s\S]*?)```/i;

export interface PlanParse {
    plan: AgentPlan | null;
    /** Why the block could not be used; null when there was no block or it parsed. */
    error: string | null;
}

/** The ```plan block in a reply, validated; no block is not an error (plan mode may answer with words alone). */
export function planFromContent(content: string): PlanParse {
    const match = FENCE.exec(content);
    if (!match) return { plan: null, error: null };
    let value: unknown;
    try {
        value = JSON.parse(match[1]!.trim());
    } catch {
        return { plan: null, error: 'The plan is not valid JSON.' };
    }
    const parsed = agentPlanSchema.safeParse(value);
    if (!parsed.success) return { plan: null, error: parsed.error.issues[0]?.message ?? 'The plan is not valid.' };
    return { plan: withIds(parsed.data), error: null };
}

function withIds(plan: z.infer<typeof agentPlanSchema>): AgentPlan {
    return {
        title: plan.title.trim(),
        steps: plan.steps.map((step, index) => ({ id: `step-${index + 1}`, title: step.title.trim(), detail: step.detail.trim(), subAgent: step.subAgent })),
    };
}

/** What the person reads, without the machine block the card already draws. */
export function stripPlan(content: string): string {
    return content.replace(FENCE, '').replace(/\n{3,}/g, '\n\n').trim();
}

export function validatePlan(value: unknown): { ok: true; plan: AgentPlan } | { ok: false; errors: string[] } {
    const parsed = agentPlanSchema.safeParse(value);
    return parsed.success ? { ok: true, plan: withIds(parsed.data) } : { ok: false, errors: parsed.error.issues.map((issue) => issue.message) };
}

/** Editing one step keeps the order and ids; the caller validates before approving. */
export function editPlanStep(plan: AgentPlan, id: string, patch: Partial<Pick<PlanStep, 'title' | 'detail' | 'subAgent'>>): AgentPlan {
    return { ...plan, steps: plan.steps.map((step) => (step.id === id ? { ...step, ...patch } : step)) };
}

export function planCounts(plan: AgentPlan): { steps: number; subAgents: number } {
    return { steps: plan.steps.length, subAgents: plan.steps.filter((step) => step.subAgent).length };
}

/** The plan as the part of the message a person could paste back; used in the execution request. */
export function planToText(plan: AgentPlan): string {
    return [`Plan: ${plan.title}`, ...plan.steps.map((step, index) => `${index + 1}. ${step.title}${step.detail ? ` — ${step.detail}` : ''}${step.subAgent ? ' [start a sub-agent]' : ''}`)].join('\n');
}

/** The message sent when the person approves: the plan, then the instruction to execute it and report. */
export function planApprovalMessage(plan: AgentPlan): string {
    return [
        'Execute the approved plan below, step by step, now.',
        'Start the sub-agents marked as such, keep each result short, and stop to ask me if a step cannot be done.',
        '',
        planToText(plan),
    ].join('\n');
}

const KEY_PREFIX = 'ap-assistant-plans:';

/** Which plan cards of a conversation were approved (message ids), so the card stays approved after a reload. */
export function readApprovedPlans(conversationId: string | null): string[] {
    if (typeof window === 'undefined' || !conversationId) return [];
    try {
        const parsed: unknown = JSON.parse(window.localStorage.getItem(`${KEY_PREFIX}${conversationId}`) ?? '[]');
        return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

export function writeApprovedPlan(conversationId: string | null, messageId: string, approved: boolean): void {
    if (typeof window === 'undefined' || !conversationId) return;
    try {
        const next = new Set(readApprovedPlans(conversationId));
        if (approved) next.add(messageId);
        else next.delete(messageId);
        window.localStorage.setItem(`${KEY_PREFIX}${conversationId}`, JSON.stringify([...next]));
    } catch {
        /* storage blocked */
    }
}
