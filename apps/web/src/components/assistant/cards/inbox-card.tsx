import { BoxIcon, ChevronRightIcon, FolderLockIcon, InboxIcon, PuzzleIcon, UserRoundIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CardFrame } from './frame';
import { inboxMeta, type InboxKind } from './git-view-models';
import type { AssistantCard } from './types';

type InboxCard = Extract<AssistantCard, { type: 'inbox' }>;

const ICON: Record<InboxKind, typeof InboxIcon> = { repository_access: FolderLockIcon, capability: PuzzleIcon, person: UserRoundIcon, environment: BoxIcon };
const TINT = { ok: 'bg-success/10 text-success', err: 'bg-destructive/10 text-destructive', warn: 'bg-warning/10 text-warning', info: 'bg-info/10 text-info', plain: 'bg-muted text-muted-foreground' } as const;

/** What is waiting for the person; each row opens the page where it is handled (a plain link: the address comes from the server). */
export function InboxCardView({ card }: { card: InboxCard }) {
    return (
        <CardFrame icon={<InboxIcon />} title="Waiting for you" meta={<span>{card.items.length}</span>}>
            {card.items.length ? (
                <ul className="divide-y">
                    {card.items.map((item, index) => {
                        const meta = inboxMeta(item.kind);
                        const Icon = ICON[meta.kind];
                        return (
                            <li key={`${item.href}-${index}`}>
                                <a href={item.href} className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                                    <span className={cn('grid size-7 shrink-0 place-items-center rounded-lg', TINT[meta.tone])} title={meta.label}><Icon className="size-3.5" aria-hidden="true" /></span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate font-medium">{item.title}</span>
                                        {item.detail ? <span className="block truncate text-xs text-muted-foreground">{item.detail}</span> : null}
                                    </span>
                                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                </a>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">Nothing is waiting for you.</p>
            )}
        </CardFrame>
    );
}
