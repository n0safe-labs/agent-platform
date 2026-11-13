import { ShieldAlertIcon } from 'lucide-react';
import { refusedWho } from './view-models';
import type { AssistantCard } from './types';

type RefusedCard = Extract<AssistantCard, { type: 'refused' }>;

export function RefusedCardView({ card }: { card: RefusedCard }) {
    const who = refusedWho(card.reason);
    return (
        <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3 text-sm" role="alert">
            <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0 flex-1">
                <p className="font-medium text-warning">I could not do that</p>
                <p className="mt-0.5 break-words text-foreground/80">{card.reason}</p>
                {who ? <p className="mt-1 text-xs text-muted-foreground">This can be done by {who}.</p> : null}
            </div>
        </div>
    );
}
