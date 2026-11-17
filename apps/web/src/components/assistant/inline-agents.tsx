import { Link } from '@tanstack/react-router';
import { GitForkIcon, LayoutGridIcon, MessageCircleQuestionIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { inlineAgentCards, type SubAgent } from '@/lib/assistant-agent';
import { cn } from '@/lib/utils';

/**
 * The sub-agents of this conversation, inline in the thread: what started, what is running, what is blocked and
 * what just finished. The rail and the task board keep the full history.
 */
export function InlineAgentProgress({ agents, onOpenBoard }: { agents: SubAgent[]; onOpenBoard?: (() => void) | undefined }) {
    const cards = inlineAgentCards(agents);
    if (!cards.length) return null;
    return (
        <section className="grid gap-1.5 rounded-xl border border-info/30 bg-info/5 px-2.5 py-2" aria-label="Sub-agent progress">
            <header className="flex items-center gap-1.5 text-xs font-medium text-info">
                <GitForkIcon className="size-3.5" aria-hidden="true" />
                <span className="flex-1">Sub-agents</span>
                <span className="text-[11px] font-normal text-muted-foreground tabular-nums">{agents.length} in this conversation</span>
                {onOpenBoard ? (
                    <Button type="button" size="xs" variant="ghost" className="text-info" onClick={onOpenBoard}>
                        <LayoutGridIcon />Board
                    </Button>
                ) : null}
            </header>
            <ul className="grid gap-1.5">
                {cards.map((card) => (
                    <li
                        key={card.jobId}
                        className={cn(
                            'grid gap-1 rounded-lg border bg-background/70 px-2 py-1.5 text-xs',
                            card.group === 'waiting' && 'border-warning/40',
                            card.group === 'active' && 'border-info/30',
                            card.group === 'done' && 'opacity-80',
                        )}
                    >
                        <div className="flex min-w-0 items-center gap-1.5">
                            <Link to="/jobs/$jobId" params={{ jobId: card.jobId }} className="min-w-0 flex-1 truncate font-medium underline-offset-4 hover:underline" title={card.title}>
                                {card.title}
                            </Link>
                            <StatusBadge tone={card.tone} pulse={card.pulse} className="shrink-0 text-[10px]">{card.stateLabel}</StatusBadge>
                        </div>
                        <p className="min-w-0 truncate text-[11px] text-muted-foreground" title={`${card.place} · ${card.activity}`}>
                            <span className="font-medium text-foreground/80">{card.place}</span> · {card.activity}
                        </p>
                        {card.group === 'done' && card.summary ? <p className="line-clamp-2 text-foreground/80">Result: {card.summary}</p> : null}
                        {card.question ? (
                            <p className="flex items-start gap-1 text-[11px] text-warning">
                                <MessageCircleQuestionIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                                <span className="line-clamp-2">{card.question}</span>
                            </p>
                        ) : null}
                    </li>
                ))}
            </ul>
            {agents.length > cards.length ? (
                <p className="text-[11px] text-muted-foreground">
                    {agents.length - cards.length} more in the task board{onOpenBoard ? ':' : '.'}{' '}
                    {onOpenBoard ? <button type="button" className="underline underline-offset-4 hover:text-foreground" onClick={onOpenBoard}>Open it</button> : null}
                </p>
            ) : null}
        </section>
    );
}
