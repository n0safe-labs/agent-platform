/**
 * Pure helpers behind the human-in-the-loop and run-debugging panels: approval jump targets, plan approval
 * detection, stored-checkpoint anchors, the debug step list, explain prompts and retry feedback. No React, no
 * network, no clock: all of it is tested.
 */

import { duration } from './format';
import { itemDomId, toolDomId, toolFailedPart } from './job-view';
import type { Session, TranscriptItem, ToolPart } from './session';
import { describeTool } from './tool-view';

// ---------------------------------------------------------------- retry feedback

export interface RetryFeedback {
    failed: string;
    constraint: string;
    differently: string;
}

/** The three categories as one note for the next run; empty fields are left out. Capped at the API's 4000. */
export function composeRetryFeedback(input: RetryFeedback): string {
    const line = (label: string, value: string) => (value.trim() ? `${label}: ${value.trim()}` : '');
    return [line('What went wrong', input.failed), line('Constraint', input.constraint), line('Do differently', input.differently)]
        .filter(Boolean)
        .join('\n')
        .slice(0, 4000);
}

// ---------------------------------------------------------------- explain prompts

const cut = (value: string | undefined, max: number): string => (value ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Ask the assistant about one tool step, with the facts it needs and no raw payload dump. */
export function explainToolPrompt(tool: Pick<ToolPart, 'name' | 'input' | 'output' | 'isError' | 'status'>): string {
    const view = describeTool(tool as ToolPart);
    const lines = [
        'Explain why this step was taken and whether it was the right decision.',
        `Tool: ${tool.name}${view.server ? ` (${view.server})` : ''}`,
        `Action: ${view.verb}${view.target ? ` ${view.target}` : ''}`,
        `Status: ${tool.isError ? 'failed' : tool.status}`,
    ];
    const input = cut(tool.input, 500);
    const output = cut(tool.output, 700);
    if (input) lines.push(`Input: ${input}`);
    if (output) lines.push(`Output: ${output}`);
    lines.push('If it was a mistake, say what the agent should have done instead.');
    return lines.join('\n').slice(0, 1600);
}

/** Ask the assistant about a notice or phase change: the platform's wording plus what it means for this run. */
export function explainNoticePrompt(item: Pick<Extract<TranscriptItem, { kind: 'notice' }>, 'type' | 'title' | 'message' | 'tone'>): string {
    return [
        'Explain this step of the agent run and what it means for the outcome.',
        `Event: ${item.type}`,
        `Title: ${item.title}`,
        ...(item.message ? [`Detail: ${cut(item.message, 600)}`] : []),
        `Tone: ${item.tone}`,
        'Say whether a person should act on it, and what to do next.',
    ]
        .join('\n')
        .slice(0, 1200);
}

// ---------------------------------------------------------------- jump to a request

/** The transcript item that announced a pending access or capability request; null when the event is not loaded. */
export function requestDomId(items: readonly TranscriptItem[], requestId: string): string | null {
    for (const item of items) {
        if (item.kind !== 'notice') continue;
        const requests = item.event.payload?.requests;
        if (!Array.isArray(requests)) continue;
        if (requests.some((entry) => entry && typeof entry === 'object' && (entry as { id?: unknown }).id === requestId)) return itemDomId(item);
    }
    return null;
}

// ---------------------------------------------------------------- stored checkpoints

export interface CheckpointLike {
    step: number;
    state: Record<string, unknown>;
    createdAt: string;
}

const text = (value: unknown): string => (typeof value === 'string' && value.trim() ? value.trim() : '');

const inside = (turn: Session['turns'][number], at: number): boolean => {
    const start = Date.parse(turn.startedAt);
    const end = turn.endedAt ? Date.parse(turn.endedAt) : null;
    return Number.isFinite(start) && at >= start && (end === null || Number.isNaN(end) || at <= end);
};

/**
 * Where a stored checkpoint sits in the transcript, when that can be known: an explicit tool or turn id in its
 * state, else the step number as the turn index. Null when the snapshot points nowhere on this page.
 */
export function checkpointDomId(checkpoint: CheckpointLike, session: Pick<Session, 'items' | 'turns'>): string | null {
    const state = checkpoint.state ?? {};
    const toolId = text(state.toolCallId) || text(state.toolId);
    if (toolId && session.items.some((item) => item.kind === 'tool' && item.tool.id === toolId)) return toolDomId(toolId);

    const turnId = text(state.turnId);
    if (turnId) {
        const turn = session.turns.find((entry) => entry.id === turnId);
        const anchor = turn ? session.items.find((item) => inside(turn, Date.parse(item.at))) : undefined;
        if (anchor) return itemDomId(anchor);
    }

    const turn = Number.isInteger(checkpoint.step) ? session.turns[checkpoint.step] : undefined;
    if (!turn) return null;
    const anchor = session.items.find((item) => inside(turn, Date.parse(item.at)));
    return anchor ? itemDomId(anchor) : null;
}

/** "paths, hash · 3 fields": the useful shape of checkpoint metadata without dumping it. */
export function checkpointStateSummary(state: Record<string, unknown>): string {
    const entries = Object.entries(state ?? {});
    if (!entries.length) return 'No metadata';
    const shown = entries
        .slice(0, 3)
        .map(([key, value]) => {
            const readable = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : Array.isArray(value) ? `${value.length} items` : 'object';
            return `${key}: ${cut(readable, 40)}`;
        });
    return `${shown.join(' · ')}${entries.length > shown.length ? ` · +${entries.length - shown.length}` : ''}`;
}

// ---------------------------------------------------------------- plan approval

export interface PlanApproval {
    source: 'question' | 'card';
    domId: string;
    title: string;
    summary: string;
    /** A question the job is actually waiting on: the answer API resumes it; a card is steered instead. */
    awaitingAnswer: boolean;
}

const PLAN_TEXT = /\bplan\b|proposal|approach|go ahead|proceed/i;

/** The latest plan the agent put up for approval: an unanswered plan question first, else a plan/proposal card. */
export function planApproval(session: Pick<Session, 'items'>, jobState: string): PlanApproval | null {
    const awaitingAnswer = jobState === 'WAITING_FOR_INPUT';
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'questions' || item.answered) continue;
        const labels = [...item.questions, ...(item.form ? item.form.steps.flatMap((step) => step.questions.map((question) => question.label)) : []), item.form?.title ?? ''];
        if (!labels.some((label) => PLAN_TEXT.test(label))) continue;
        return {
            source: 'question',
            domId: itemDomId(item),
            title: item.form?.title || 'The agent asked about its plan',
            summary: item.questions.join(' ').slice(0, 300),
            awaitingAnswer,
        };
    }
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'present') continue;
        const key = item.card.key ?? '';
        if (!(PLAN_TEXT.test(key) || PLAN_TEXT.test(item.card.title))) continue;
        return {
            source: 'card',
            domId: itemDomId(item),
            title: item.card.title || 'Plan',
            summary: (item.card.body ?? '').replace(/\s+/g, ' ').slice(0, 300),
            awaitingAnswer: jobState === 'WAITING_FOR_INPUT',
        };
    }
    return null;
}

// ---------------------------------------------------------------- debugger steps

export interface DebugStep {
    id: string;
    domId: string;
    label: string;
    tool: string;
    durationMs: number | null;
    error: string | null;
    at: string;
}

/** What the run debugger lists: every tool call with its timing and failure, plus error notices. */
export function debugSteps(items: readonly TranscriptItem[]): DebugStep[] {
    const steps: DebugStep[] = [];
    for (const item of items) {
        if (item.kind === 'tool') {
            const view = describeTool(item.tool);
            const failed = toolFailedPart(item.tool);
            steps.push({
                id: `step-${item.tool.id}`,
                domId: itemDomId(item),
                label: `${view.verb}${view.target ? ` ${view.target}` : ''}`,
                tool: item.tool.name,
                durationMs: item.tool.durationMs ?? null,
                error: failed ? (item.tool.output ?? 'failed or denied').split('\n')[0]?.slice(0, 140) ?? 'failed or denied' : null,
                at: item.at,
            });
        } else if (item.kind === 'notice' && item.tone === 'err') {
            steps.push({
                id: `error-${item.key}`,
                domId: itemDomId(item),
                label: item.title,
                tool: '—',
                durationMs: null,
                error: (item.message ?? item.title).replace(/\s+/g, ' ').slice(0, 140),
                at: item.at,
            });
        }
    }
    return steps;
}

/** "340ms", "12s", "—": the debugger's duration column. */
export const debugDuration = (ms: number | null): string => (ms === null || !Number.isFinite(ms) ? '—' : ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : duration(ms));
