/**
 * Escalation (`agent.needs_help`): the agent stopped instead of guessing and asked one question. The job already parks
 * on the validated question channel; this module normalises both shapes the event can take (a dedicated event from a
 * host that forwards it, or the `needs-help` card the loop always shows) for the dashboard and telemetry.
 */

export const NEEDS_HELP_EVENT = 'agent.needs_help';
export const NEEDS_HELP_KEY = 'needs-help';
const NEEDS_HELP_FENCE = /```agent-needs-help\s*\n([\s\S]*?)```/;
const MAX_QUESTION = 300;

export interface RuntimeEscalation {
    question: string;
    context?: string;
    assume?: string;
    step?: number;
}

type JobEventLike = { type?: string; payload?: Record<string, unknown> | null };

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined);

function normalize(raw: Record<string, unknown> | null): RuntimeEscalation | null {
    const question = text(raw?.question, MAX_QUESTION);
    if (!question) return null;
    const context = text(raw?.context, 600);
    const assume = text(raw?.assume, 200);
    const step = count(raw?.step);
    return { question, ...(context ? { context } : {}), ...(assume ? { assume } : {}), ...(step ? { step } : {}) };
}

/** The newest escalation in the event stream, from its own event or from the card, or null. */
export function needsHelpOf(events: readonly JobEventLike[]): RuntimeEscalation | null {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        const payload = event?.payload;
        if (!payload) continue;
        if (event.type === NEEDS_HELP_EVENT) {
            const escalation = normalize(payload);
            if (escalation) return escalation;
        }
        const card = payload.card as Record<string, unknown> | undefined;
        if (event.type !== 'agent.present' || card?.key !== NEEDS_HELP_KEY || typeof card.body !== 'string') continue;
        const match = NEEDS_HELP_FENCE.exec(card.body);
        if (!match) continue;
        try {
            const parsed: unknown = JSON.parse(match[1] ?? '');
            if (parsed && typeof parsed === 'object') {
                const escalation = normalize(parsed as Record<string, unknown>);
                if (escalation) return escalation;
            }
        } catch {
            // A truncated card is skipped; an earlier escalation still stands.
        }
    }
    return null;
}

/** True when the run stopped to ask: the dashboard mounts its escalation panel only then. */
export function hasNeedsHelp(events: readonly JobEventLike[]): boolean {
    return needsHelpOf(events) !== null;
}
