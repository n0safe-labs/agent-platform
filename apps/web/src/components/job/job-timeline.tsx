import { Fragment, useEffect, useMemo, useState } from 'react';
import { FilterXIcon, PinIcon, PinOffIcon, SearchIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, SelectField } from '@/components/app/kit';
import { readJobDensity, writeJobDensity, type JobDensity } from '@/lib/job-density';
import { EMPTY_TIMELINE_FILTERS, eventPhase, eventTool, filterTimeline, isTimelineFiltered, timelineCounts, type TimelineFilters } from '@/lib/job-timeline';
import type { JobEvent } from '@/lib/session';
import { cn } from '@/lib/utils';
import { DensityToggle } from './density-toggle';
import { eventLabel } from './event-label';

const TONE: Record<string, string> = {
    error: 'border-destructive/40 text-destructive',
    warn: 'border-warning/40 text-warning',
    info: 'text-muted-foreground',
    debug: 'text-muted-foreground/70',
};

/** A run of consecutive events from the same tool, so a long call sequence folds to its last few rows. */
type Group = { key: string; tool: string; events: JobEvent[] };

function groupByTool(events: readonly JobEvent[]): Group[] {
    const groups: Group[] = [];
    for (const event of events) {
        const tool = eventTool(event);
        const last = groups[groups.length - 1];
        if (tool && last && last.tool === tool) last.events.push(event);
        else groups.push({ key: event.id, tool, events: [event] });
    }
    return groups;
}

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
    const [raw, setRaw] = useState(false);
    const [density, setDensity] = useState<JobDensity>('comfortable');
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

    useEffect(() => setDensity(readJobDensity()), []);
    const changeDensity = (next: JobDensity) => {
        setDensity(next);
        writeJobDensity(next);
    };
    const compact = density === 'compact';

    const counts = useMemo(() => timelineCounts(events, filters), [events, filters]);
    const shown = useMemo(() => filterTimeline(events, filters), [events, filters]);
    const visible = onlyPinned && pinnedIds && pinnedIds.size ? shown.filter((event) => pinnedIds.has(event.id)) : shown;
    const filtered = isTimelineFiltered(filters);
    const set = (patch: Partial<TimelineFilters>) => onChange({ ...filters, ...patch });

    const needle = filters.query.trim().toLowerCase();
    const errorCount = useMemo(
        () => events.filter((event) => event.level === 'error'
            && (!filters.tool || eventTool(event) === filters.tool)
            && (!filters.phase || eventPhase(event) === filters.phase)
            && (!needle || `${event.type} ${event.message ?? ''}`.toLowerCase().includes(needle))).length,
        [events, filters.tool, filters.phase, needle],
    );

    const flattened = onlyPinned && pinnedIds?.size;
    const groups = useMemo(() => (flattened ? [] : groupByTool(visible)), [flattened, visible]);
    const rows = useMemo<Array<{ kind: 'event'; event: JobEvent } | { kind: 'group'; group: Group }>>(
        () => (flattened
            ? visible.map((event) => ({ kind: 'event' as const, event }))
            : groups.map((group) => ({ kind: 'group' as const, group }))),
        [flattened, groups, visible],
    );

    const row = (event: JobEvent) => {
        const pinned = pinnedIds?.has(event.id) ?? false;
        const label = eventLabel(event.type, event.level);
        return (
            <li key={event.id} className={cn('grid min-w-0 grid-cols-[4rem_3.5rem_minmax(0,1fr)_1.5rem] items-start gap-2 border-b px-2 last:border-b-0 hover:bg-muted/30 sm:grid-cols-[5.25rem_4.5rem_minmax(0,1fr)_1.5rem]', compact ? 'py-0.5' : 'py-1')}>
                <time dateTime={event.createdAt} className="truncate text-muted-foreground tabular-nums" title={event.createdAt}>{new Date(event.createdAt).toLocaleTimeString(undefined, { hour12: false })}</time>
                <span className="flex min-w-0 items-center gap-1">
                    <Badge variant="outline" className={cn('h-4 shrink-0 px-1 text-[9px] font-normal', TONE[event.level])}>{event.level}</Badge>
                    <span className="truncate text-muted-foreground tabular-nums">#{event.seq}</span>
                </span>
                <span className="min-w-0 break-words">
                    <span className="text-foreground" {...(raw ? {} : { title: label })}>{raw ? event.type : label}</span>
                    {event.message ? <span className="text-muted-foreground"> · {event.message}</span> : null}
                </span>
                {onTogglePin ? (
                    <button type="button" className={cn('grid size-5 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50', pinned && 'text-warning')} aria-pressed={pinned} aria-label={pinned ? `Unpin event ${event.seq}` : `Pin event ${event.seq}`} title={pinned ? 'Unpin this event' : 'Pin this event'} onClick={() => onTogglePin(event)}>
                        {pinned ? <PinOffIcon className="size-3" /> : <PinIcon className="size-3" />}
                    </button>
                ) : null}
            </li>
        );
    };

    return (
        <section className="grid min-w-0 gap-2" id="timeline" aria-label="Job timeline">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">Timeline</h3>
                <span className="text-[11px] text-muted-foreground tabular-nums">{visible.length} of {counts.total} events</span>
                {filters.errors || errorCount ? (
                    <Button size="xs" variant={filters.errors ? 'default' : 'outline'} aria-pressed={filters.errors} title={`${errorCount} error event${errorCount === 1 ? '' : 's'} in this job`} onClick={() => set({ errors: !filters.errors })}>
                        <TriangleAlertIcon />{errorCount} error{errorCount === 1 ? '' : 's'}
                    </Button>
                ) : null}
                <div className="relative ml-auto min-w-40 flex-1 sm:max-w-64">
                    <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input className="h-8 pl-7" type="search" placeholder="Filter events" aria-label="Filter events" value={filters.query} onChange={(event) => set({ query: event.target.value })} />
                </div>
                <SelectField
                    small
                    className="w-40"
                    value={filters.tool}
                    options={counts.tools.map((tool) => ({ value: tool.value, label: `${tool.label} (${tool.count})` }))}
                    clearLabel={`All tools (${events.length})`}
                    onChange={(value) => set({ tool: value })}
                />
                <SelectField
                    small
                    className="w-36"
                    value={filters.phase}
                    options={counts.phases.map((phase) => ({ value: phase.value, label: `${phase.label} (${phase.count})` }))}
                    clearLabel="All phases"
                    onChange={(value) => set({ phase: value })}
                />
                <DensityToggle value={density} onChange={changeDensity} />
                <Button size="xs" variant={raw ? 'default' : 'ghost'} aria-pressed={raw} title="Show raw event type identifiers" onClick={() => setRaw((value) => !value)}>Raw names</Button>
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
                <ol className="max-h-[calc(100dvh-16rem)] min-w-0 overflow-auto rounded-md border bg-muted/10 font-mono text-[11px]">
                    {rows.map((entry) => {
                        if (entry.kind === 'event') return row(entry.event);
                        const { group } = entry;
                        if (!group.tool || group.events.length === 1) return <Fragment key={group.key}>{group.events.map((event) => row(event))}</Fragment>;
                        const hidden = group.events.length - 4;
                        const open = hidden <= 0 || expanded.has(group.key);
                        const folded = open ? group.events : group.events.slice(-4);
                        const hide = hidden > 0 && !expanded.has(group.key);
                        return (
                            <Fragment key={group.key}>
                                <li className="flex items-center gap-2 border-b bg-muted/20 px-2 py-0.5 text-[10px] text-muted-foreground">
                                    <span className="min-w-0 flex-1 truncate">{group.tool} · {group.events.length} call{group.events.length === 1 ? '' : 's'}</span>
                                </li>
                                {folded.map(row)}
                                {hidden > 0 ? (
                                    <li className="border-b px-2 py-1 last:border-b-0">
                                        <Button size="xs" variant="ghost" aria-expanded={!hide} onClick={() => setExpanded((current) => {
                                            const next = new Set(current);
                                            if (next.has(group.key)) next.delete(group.key);
                                            else next.add(group.key);
                                            return next;
                                        })}>
                                            {hide ? `Show all ${group.events.length}` : 'Show last 4'}
                                        </Button>
                                    </li>
                                ) : null}
                            </Fragment>
                        );
                    })}
                </ol>
            )}
        </section>
    );
}
