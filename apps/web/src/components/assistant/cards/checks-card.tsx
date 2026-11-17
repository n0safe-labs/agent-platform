import { ListChecksIcon } from 'lucide-react';
import { StatusBadge } from '@/components/app/kit';
import { CardFrame, Chip } from './frame';
import { checksHeadline, shortSha, sortChecks } from './git-view-models';
import { CheckStatusIcon, OutLink } from './parts';
import { excerpt } from './view-models';
import type { AssistantCard } from './types';

type ChecksCard = Extract<AssistantCard, { type: 'checks' }>;

export function ChecksCardView({ card }: { card: ChecksCard }) {
    const head = checksHeadline(card.state, card.items);
    const rows = sortChecks(card.items);
    return (
        <CardFrame
            icon={<ListChecksIcon />}
            title={<>Checks of {card.repository}</>}
            meta={
                <>
                    {card.ref ? <Chip title={`Checks for ${card.ref}`}>for {shortSha(card.ref, 12)}</Chip> : null}
                    <StatusBadge tone={head.tone} pulse={card.state === 'pending'}>{head.label}</StatusBadge>
                </>
            }
        >
            {rows.length ? (
                <ul className="divide-y">
                    {rows.map((check, index) => {
                        const summary = excerpt(check.summary, 240).text;
                        return (
                            <li key={`${check.name}-${index}`} className="flex items-start gap-2.5 px-3.5 py-2">
                                <span className="mt-0.5 shrink-0"><CheckStatusIcon status={check.status} /></span>
                                <div className="min-w-0 flex-1">
                                    <p className={check.status === 'failure' ? 'font-medium break-words text-destructive' : 'font-medium break-words'}>{check.name}</p>
                                    {summary && (check.status === 'failure' || check.status === 'pending') ? <p className="mt-0.5 text-xs leading-snug break-words whitespace-pre-wrap text-muted-foreground">{summary}</p> : null}
                                </div>
                                <OutLink url={check.url} label={`Open ${check.name}`} />
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">No check has run on this yet.</p>
            )}
        </CardFrame>
    );
}
