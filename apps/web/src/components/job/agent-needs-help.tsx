import { useMemo } from 'react';
import { ShieldAlertIcon } from 'lucide-react';
import { EmptyState } from '@/components/app/kit';
import type { Session } from '@/lib/session';
import { itemDomId } from '@/lib/job-view';
import { cn } from '@/lib/utils';

export type Escalation = { question: string; context?: string; assume?: string; step?: number };

const FENCE = /```agent-needs-help\s*\n([\s\S]*?)```/;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** The latest escalation the agent asked for (a `needs-help` card), or null. */
export function needsHelpOf(session: Pick<Session, 'items'>): Escalation | null {
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'present' || item.card.key !== 'needs-help' || typeof item.card.body !== 'string') continue;
        const match = FENCE.exec(item.card.body);
        if (!match) continue;
        try {
            const parsed = JSON.parse(match[1]) as Record<string, unknown>;
            const question = text(parsed.question, 300);
            if (!question) continue;
            const context = text(parsed.context, 600);
            const assume = text(parsed.assume, 200);
            const step = typeof parsed.step === 'number' && Number.isFinite(parsed.step) ? Math.floor(parsed.step) : undefined;
            return { question, ...(context ? { context } : {}), ...(assume ? { assume } : {}), ...(step ? { step } : {}) };
        } catch {
            // A truncated card is ignored: an earlier escalation may still be shown.
        }
    }
    return null;
}

/** The question row the reader answers in: the run pauses on it and the answer resumes the job. */
function answerTarget(session: Pick<Session, 'items'>): { id: string; answered: boolean } | null {
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind === 'questions') return { id: itemDomId(item), answered: item.answered };
    }
    return null;
}

/**
 * The escalation panel: why the run stopped, the one question it cannot answer alone, and what it would assume without
 * an answer. The question itself is answered in the question card the run parked on (the link jumps to it).
 */
export function AgentNeedsHelp({ session }: { session: Session }) {
    const escalation = useMemo(() => needsHelpOf(session), [session]);
    const target = useMemo(() => answerTarget(session), [session]);
    if (!escalation) return <EmptyState icon={<ShieldAlertIcon />} title="The agent did not need help">A run that cannot decide something alone asks one question here and waits, instead of guessing.</EmptyState>;
    return (
        <div className="grid gap-3 text-sm">
            <div className="rounded-md border border-warning/40 bg-warning/5 p-3">
                <p className="font-medium">{escalation.question}</p>
                {escalation.context ? <p className="mt-1 text-xs text-muted-foreground">{escalation.context}</p> : null}
                {escalation.assume ? <p className="mt-1 text-xs text-muted-foreground">Without an answer it would assume: {escalation.assume}</p> : null}
            </div>
            {target ? (
                <p className={cn('text-xs', target.answered ? 'text-muted-foreground' : 'text-warning')}>
                    {target.answered ? 'Answered; the job continues from the answer.' : <a className="underline underline-offset-2" href={`#${target.id}`}>Answer the question in the session</a>}
                    {escalation.step ? ` · paused at step ${escalation.step}` : ''}
                </p>
            ) : null}
        </div>
    );
}
