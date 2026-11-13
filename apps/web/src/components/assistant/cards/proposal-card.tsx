import { Link } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { ArrowRightIcon, BotMessageSquareIcon, CheckCircle2Icon, CircleHelpIcon, FlaskConicalIcon, MessageSquareIcon, SaveIcon, ScanSearchIcon, SearchIcon, TriangleAlertIcon, XCircleIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { LoadingButton } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useApplyResult } from '../use-thread-cache';
import { useCardActions } from './context';
import { canDecide, proposalDetails, proposalKind, proposalMeta, type ProposalIcon } from './git-view-models';
import type { AssistantCard } from './types';

type ProposalCard = Extract<AssistantCard, { type: 'proposal' }>;

const ICON: Record<ProposalIcon, typeof BotMessageSquareIcon> = { review: ScanSearchIcon, test: FlaskConicalIcon, investigate: SearchIcon, message: MessageSquareIcon, save: SaveIcon, other: CircleHelpIcon };

/**
 * Something the assistant wants a person to confirm. The decision goes out with the id of the MESSAGE the card sits on.
 * Nothing here listens for Enter: confirming always takes a click.
 */
export function ProposalCardView({ card, messageId }: { card: ProposalCard; messageId?: string | undefined }) {
    const apply = useApplyResult();
    const { compose } = useCardActions();
    const [chosen, setChosen] = useState<'confirm' | 'cancel' | null>(null);
    const decide = useMutation(
        orpc.assistant.decide.mutationOptions({
            onSuccess: (data) => apply(data, 'merge'),
            onSettled: () => setChosen(null),
        }),
    );
    const meta = proposalMeta(card.status);
    const Icon = ICON[proposalKind(card.kind)];
    const details = proposalDetails(card.details);
    const live = canDecide(card.status, decide.isPending) && Boolean(messageId);
    const run = (decision: 'confirm' | 'cancel') => {
        if (!messageId || decide.isPending) return;
        setChosen(decision);
        decide.mutate({ messageId, decision });
    };

    return (
        <section
            className={cn(
                'overflow-hidden rounded-xl border-2 bg-card text-sm shadow-sm',
                meta.status === 'pending' && 'border-primary/50 bg-primary/5',
                meta.status === 'confirmed' && 'border-success/50 bg-success/5',
                meta.status === 'failed' && 'border-destructive/50 bg-destructive/5',
                meta.status === 'cancelled' && 'border-border opacity-75',
            )}
            aria-label={`${card.title}: ${meta.label}`}
        >
            <header className="flex items-start gap-3 px-4 pt-3.5">
                <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', meta.status === 'confirmed' ? 'bg-success/15 text-success' : meta.status === 'failed' ? 'bg-destructive/15 text-destructive' : meta.status === 'cancelled' ? 'bg-muted text-muted-foreground' : 'bg-primary/15 text-primary')}>
                    <Icon className="size-4.5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{meta.status === 'pending' ? 'Confirm?' : meta.label}</p>
                    <h4 className="text-base leading-snug font-semibold break-words">{card.title}</h4>
                </div>
            </header>
            <div className="grid gap-3 px-4 pt-2 pb-3.5">
                {card.summary ? <p className="leading-relaxed break-words text-muted-foreground">{card.summary}</p> : null}
                {details.length ? (
                    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg border bg-background/60 px-3 py-2 text-[13px]">
                        {details.map((detail, index) => (
                            <div key={`${detail.label}-${index}`} className="contents">
                                <dt className="text-muted-foreground">{detail.label}</dt>
                                <dd className="min-w-0 font-medium break-words">{detail.value}</dd>
                            </div>
                        ))}
                    </dl>
                ) : null}

                {meta.status === 'pending' ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <LoadingButton type="button" size="sm" loading={decide.isPending && chosen === 'confirm'} disabled={!live} onClick={() => run('confirm')}><CheckCircle2Icon />Confirm</LoadingButton>
                        <Button type="button" size="sm" variant="outline" disabled={!live} onClick={() => run('cancel')}><XIcon />Cancel</Button>
                        {!messageId ? <span className="text-xs text-muted-foreground">Open the conversation to answer.</span> : null}
                    </div>
                ) : null}
                {decide.isError ? (
                    <p className="flex items-start gap-1.5 text-xs text-destructive" role="alert"><TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{decide.error.message}</span></p>
                ) : null}

                {meta.status === 'confirmed' ? (
                    <p className="flex flex-wrap items-center gap-2 text-success">
                        <CheckCircle2Icon className="size-4" aria-hidden="true" />
                        <span className="font-medium">Done, it is running.</span>
                        {card.jobId ? <Link to="/jobs/$jobId" params={{ jobId: card.jobId }} className="inline-flex items-center gap-1 underline underline-offset-4">Open the job<ArrowRightIcon className="size-3.5" aria-hidden="true" /></Link> : null}
                    </p>
                ) : null}
                {meta.status === 'cancelled' ? <p className="flex items-center gap-2 text-muted-foreground"><XCircleIcon className="size-4" aria-hidden="true" />Cancelled. Nothing was done.</p> : null}
                {meta.status === 'failed' ? (
                    <div className="grid gap-2">
                        <p className="flex items-start gap-1.5 text-destructive" role="alert"><TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{card.error ?? 'It could not be started.'}</span></p>
                        <div>
                            <Button type="button" size="xs" variant="outline" onClick={() => compose(card.title)}>Retry</Button>
                            <span className="ml-2 text-xs text-muted-foreground">Puts the request back in the message box; nothing is sent.</span>
                        </div>
                    </div>
                ) : null}
            </div>
        </section>
    );
}
