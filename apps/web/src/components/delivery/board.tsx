import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DataSourceBadge } from '@/components/app/data-source';
import { ListSkeleton, Notice, StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { deliveryApi } from './api';
import { BOARD_COLUMNS, BOARD_META, buildBoard, cardsByColumn, countByColumn, type BoardCard, type BoardColumn, type BoardJob } from './board-model';

const SHOWN_PER_COLUMN = 6;

/** Where to go for the full list behind a column, when a column is trimmed. */
const MORE_LINK: Record<BoardColumn, { to: string; search: Record<string, string>; label: string }> = {
    gate: { to: '/releases-center', search: {}, label: 'Open release center' },
    failing: { to: '/delivery', search: { tab: 'readiness' }, label: 'Open release readiness' },
    ready: { to: '/releases-center', search: {}, label: 'Open release center' },
    released: { to: '/delivery', search: { tab: 'changesets' }, label: 'Open changesets' },
};

/**
 * The pipeline board. Data comes from the same queries as the detail sections below, so the counts and the
 * details never disagree: one fetch, one shared cache.
 */
export function DeliveryBoard({ ready, column }: { ready: boolean; column?: BoardColumn }) {
    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 100, sortBy: 'updatedAt' } }),
        enabled: ready,
        refetchInterval: 60_000,
    });
    const readiness = useQuery({ queryKey: ['delivery', 'readiness'], queryFn: () => deliveryApi.readiness(), enabled: ready });
    const previews = useQuery({ queryKey: ['delivery', 'preview'], queryFn: () => deliveryApi.previews(), enabled: ready });
    const changesets = useQuery({ queryKey: ['delivery', 'changesets'], queryFn: deliveryApi.changesets, enabled: ready });

    if (!ready) return null;

    const jobsList = (jobs.data?.jobs ?? []) as BoardJob[];
    const cards = buildBoard({
        jobs: jobsList,
        readiness: readiness.data?.reports ?? [],
        previews: previews.data?.previews ?? [],
        changesets: changesets.data?.changesets ?? [],
    });
    const counts = countByColumn(cards);
    const byColumn = cardsByColumn(cards);
    const loading = jobs.isLoading || readiness.isLoading || previews.isLoading || changesets.isLoading;
    const errors = [jobs, readiness, previews, changesets].flatMap((query) => (query.isError ? [query.error.message] : []));
    const visible = column ? BOARD_COLUMNS.filter((id) => id === column) : BOARD_COLUMNS;

    return (
        <section aria-labelledby="delivery-board" className="grid gap-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                    <h2 id="delivery-board" className="text-lg font-semibold tracking-tight">What ships next</h2>
                    <p className="text-sm text-muted-foreground">
                        One board across release trains, readiness reports, previews and changesets. Recorded state, missing evidence and forecasts are labelled instead of blended.
                    </p>
                </div>
                <Badge>{cards.length} item{cards.length === 1 ? '' : 's'}</Badge>
            </div>

            <nav aria-label="Board column" className="flex flex-wrap gap-1.5">
                <Button asChild size="sm" variant={column ? 'ghost' : 'secondary'}>
                    <Link to="/delivery" search={{ tab: 'board' }} aria-current={column ? undefined : 'true'}>All columns</Link>
                </Button>
                {BOARD_COLUMNS.map((id) => (
                    <Button key={id} asChild size="sm" variant={column === id ? 'secondary' : 'ghost'}>
                        <Link to="/delivery" search={{ tab: 'board', column: id }} aria-current={column === id ? 'true' : undefined}>
                            {BOARD_META[id].label} <span className="text-muted-foreground">{counts[id]}</span>
                        </Link>
                    </Button>
                ))}
            </nav>

            {errors.length ? (
                <Notice tone="warn" title="Some sources could not be read">
                    The board shows only what loaded. {errors[0]}
                </Notice>
            ) : null}

            {loading ? (
                <ListSkeleton rows={4} />
            ) : (
                <div className={cn('grid gap-3 md:grid-cols-2', !column && 'xl:grid-cols-4')}>
                    {visible.map((id) => (
                        <Column
                            key={id}
                            id={id}
                            cards={byColumn[id]}
                            total={counts[id]}
                        />
                    ))}
                </div>
            )}
        </section>
    );
}

function Column({ id, cards, total }: { id: BoardColumn; cards: BoardCard[]; total: number }) {
    const meta = BOARD_META[id];
    const shown = cards.slice(0, SHOWN_PER_COLUMN);
    const more = MORE_LINK[id];
    return (
        <section aria-labelledby={`board-${id}`} className="grid min-w-0 content-start gap-2 rounded-xl border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={`board-${id}`} className="text-sm font-semibold">{meta.label}</h3>
                <StatusBadge tone={meta.tone}>{total}</StatusBadge>
            </div>
            <p className="text-xs text-muted-foreground">{meta.description}</p>
            {shown.length ? (
                shown.map((card) => <Card key={card.id} card={card} />)
            ) : (
                <p className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">{meta.empty}</p>
            )}
            {cards.length > shown.length ? (
                <Link
                    to={more.to as never}
                    search={more.search as never}
                    className="inline-flex items-center gap-1 text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    {cards.length - shown.length} more <ArrowRightIcon className="size-3" aria-hidden="true" /> {more.label}
                </Link>
            ) : null}
        </section>
    );
}

function Card({ card }: { card: BoardCard }) {
    const { action } = card;
    return (
        <article className="grid min-w-0 gap-2 rounded-lg border bg-card p-3">
            <header className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{card.title}</p>
                    <p className="break-words text-xs text-muted-foreground">
                        {card.repository} · {card.at ? relativeTime(card.at) : 'time not recorded'}
                    </p>
                </div>
                <DataSourceBadge source={card.source} />
            </header>
            <p className="break-words text-sm">{card.reason}</p>
            {card.meta ? <p className="text-xs text-muted-foreground">{card.meta}</p> : null}
            <div>
                {action.href ? (
                    <Button asChild size="sm" variant="outline">
                        <a href={action.href} target="_blank" rel="noreferrer">{action.label}</a>
                    </Button>
                ) : (
                    <Button asChild size="sm" variant="outline">
                        <Link to={action.to as never} params={action.params as never} search={action.search as never}>{action.label}</Link>
                    </Button>
                )}
            </div>
        </article>
    );
}
