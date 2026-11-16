import { useMemo, useState } from 'react';
import { FilterXIcon, PinIcon, PinOffIcon, SearchIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, SelectField } from '@/components/app/kit';
import { EMPTY_TIMELINE_FILTERS, filterTimeline, isTimelineFiltered, timelineCounts, type TimelineFilters } from '@/lib/job-timeline';
import type { JobEvent } from '@/lib/session';
import { cn } from '@/lib/utils';

const TONE: Record<string, string> = {
    error: 'border-destructive/40 text-destructive',
    warn: 'border-warning/40 text-warning',
    info: 'text-muted-foreground',
    debug: 'text-muted-foreground/70',
};

/**
 * The job's event timeline with the filters a long run needs: a tool, a phase, errors only, or free text, each with the
 * count it would show. The filters live in the URL, so a link to "the failures of this tool" survives a reload.
 */
export function JobTimeline({ events, filters, onChange, pinnedIds, onTogglePin }: {
    events: readonly JobEvent[];
    filters: TimelineFilters;
    onChange: (filters: TimelineFilters) => void;
    /** Events this browser pinned; the toolbar can show only these. */
    pinnedIds?: ReadonlySet<string>;
    onTogglePin?: (event: JobEvent) => void;
}) {
    const [onlyPinned, setOnlyPinned] = useState(false);
    const counts = useMemo(() => timelineCounts(events, filters), [events, filters]);
    const shown = useMemo(() => filterTimeline(events, filters), [events, filters]);
    const visible = onlyPinned && pinnedIds && pinnedIds.size ? shown.filter((event) => pinnedIds.has(event.id)) : shown;
    const filtered = isTimelineFiltered(filters);
    const set = (patch: Partial<TimelineFilters>) => onChange({ ...filters, ...patch });

    return (
        <section className="grid gap-2" aria-label="Job timeline">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">Timeline</h3>
                <span className="text-[11px] text-muted-foreground tabular-nums">{visible.length} of {counts.total} events</span>
                {counts.errors ? (
                    <Button size="xs" variant={filters.errors ? 'default' : 'outline'} aria-pressed={filters.errors} onClick={() => set({ errors: !filters.errors })}>
                        <TriangleAlertIcon />{counts.errors} error{counts.errors === 1 ? '' : 's'}
                    </Button>
                ) : null}
                <div className="relative ml-auto min-w-44 flex-1 sm:max-w-64">
                    <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input className="h-8 pl-7" type="search" placeholder="Filter events" aria-label="Filter events" value={filters.query} onChange={(event) => set({ query: event.target.value })} />
                </div>
                <SelectField
                    small
                    className="w-44"
                    value={filters.tool}
                    options={counts.tools.map((tool) => ({ value: tool.value, label: `${tool.label} (${tool.count})` }))}
                    clearLabel={`All tools (${events.length})`}
                    onChange={(value) => set({ tool: value })}
                />
                <SelectField
                    small
                    className="w-40"
                    value={filters.phase}
                    options={counts.phases.map((phase) => ({ value: phase.value, label: `${phase.label} (${phase.count})` }))}
                    clearLabel="All phases"
                    onChange={(value) => set({ phase: value })}
                />
                {filtered ? <Button size="xs" variant="ghost" onClick={() => onChange(EMPTY_TIMELINE_FILTERS)}><FilterXIcon />Clear</Button> : null}
                {pinnedIds && onTogglePin ? (
                    <Button size="xs" variant={onlyPinned ? 'default' : 'outline'} aria-pressed={onlyPinned} disabled={!pinnedIds.size} title={pinnedIds.size ? 'Show only pinned events' : 'Pin an event first'} onClick={() => setOnlyPinned((value) => !value)}>
                        <PinIcon />Pinned{pinnedIds.size ? ` ${pinnedIds.size}` : ''}
                    </Button>
                ) : null}
            </div>

            {!events.length ? (
                <EmptyState icon={<SearchIcon />} title="No events yet">The orchestrator and agent events for this job appear here as they happen.</EmptyState>
            ) : !visible.length ? (
                <p className="py-8 text-center text-sm text-muted-foreground">{onlyPinned ? 'No pinned event matches this filter.' : 'No event matches this filter.'} <Button size="xs" variant="ghost" onClick={() => onChange(EMPTY_TIMELINE_FILTERS)}>Clear the filters</Button></p>
            ) : (
                <ol className="max-h-[calc(100dvh-16rem)] overflow-auto rounded-md border bg-muted/10 font-mono text-[11px]">
                    {visible.map((event) => {
                        const pinned = pinnedIds?.has(event.id) ?? false;
                        return (
                            <li key={event.id} className="grid grid-cols-[5.5rem_5rem_minmax(0,1fr)_1.5rem] gap-2 border-b px-2 py-1 last:border-b-0 hover:bg-muted/30">
                                <time dateTime={event.createdAt} className="text-muted-foreground tabular-nums" title={event.createdAt}>{new Date(event.createdAt).toLocaleTimeString(undefined, { hour12: false })}</time>
                                <span className="flex items-center gap-1">
                                    <Badge variant="outline" className={cn('h-4 px-1 text-[9px] font-normal', TONE[event.level])}>{event.level}</Badge>
                                    <span className="text-muted-foreground tabular-nums">#{event.seq}</span>
                                </span>
                                <span className="min-w-0 break-words"><span className="text-foreground">{event.type}</span>{event.message ? <span className="text-muted-foreground"> · {event.message}</span> : null}</span>
                                {onTogglePin ? (
                                    <button type="button" className={cn('grid size-5 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50', pinned && 'text-warning')} aria-pressed={pinned} aria-label={pinned ? `Unpin event ${event.seq}` : `Pin event ${event.seq}`} title={pinned ? 'Unpin this event' : 'Pin this event'} onClick={() => onTogglePin(event)}>
                                        {pinned ? <PinOffIcon className="size-3" /> : <PinIcon className="size-3" />}
                                    </button>
                                ) : null}
                            </li>
                        );
                    })}
                </ol>
            )}
        </section>
    );
}
