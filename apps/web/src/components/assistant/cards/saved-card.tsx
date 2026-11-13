import { BrainIcon, CheckIcon, GlobeIcon, SendIcon } from 'lucide-react';
import { savedLabel } from './view-models';
import type { AssistantCard } from './types';

type SavedCard = Extract<AssistantCard, { type: 'saved' }>;

const ICON = { environment: GlobeIcon, memory: BrainIcon, message: SendIcon } as const;

export function SavedCardView({ card }: { card: SavedCard }) {
    const Icon = ICON[card.what];
    return (
        <div className="flex items-start gap-3 rounded-xl border border-success/30 bg-success/5 px-3.5 py-2.5 text-sm" role="status">
            <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-success/15 text-success"><CheckIcon className="size-3.5" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 font-medium">
                    <Icon className="size-3.5 text-success" aria-hidden="true" />{savedLabel(card.what)}
                    <span className="min-w-0 truncate font-normal text-muted-foreground">· {card.title}</span>
                </p>
                {card.detail ? <p className="mt-0.5 text-[13px] break-words text-muted-foreground">{card.detail}</p> : null}
            </div>
        </div>
    );
}
