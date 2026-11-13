import { LayoutGridIcon } from 'lucide-react';
import { CardFrame } from './frame';
import { statTiles } from './git-view-models';
import type { AssistantCard } from './types';

type StatsCard = Extract<AssistantCard, { type: 'stats' }>;

/** Number tiles in a grid; no chart. */
export function StatsCardView({ card }: { card: StatsCard }) {
    const tiles = statTiles(card.items);
    return (
        <CardFrame icon={<LayoutGridIcon />} title={card.title || 'Numbers'}>
            {tiles.length ? (
                <ul className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3">
                    {tiles.map((tile, index) => (
                        <li key={`${tile.label}-${index}`} className="grid content-start gap-0.5 bg-card px-3.5 py-3">
                            <span className="text-xl font-semibold tracking-tight tabular-nums">{tile.value}</span>
                            <span className="text-xs text-muted-foreground">{tile.label}</span>
                            {tile.hint ? <span className="text-[11px] text-muted-foreground/80">{tile.hint}</span> : null}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">No number to show.</p>
            )}
        </CardFrame>
    );
}
