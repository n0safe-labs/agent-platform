import { useMemo, useState } from 'react';
import { ScrollTextIcon, SearchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState } from '@/components/app/kit';
import type { JobEvent } from '@/lib/session';
import { cn } from '@/lib/utils';
import { eventLabel } from './event-label';

const LEVELS = ['all', 'error', 'warn', 'info', 'debug'] as const;
type Level = (typeof LEVELS)[number];

const TONE: Record<string, string> = {
    error: 'border-destructive/40 text-destructive',
    warn: 'border-warning/40 text-warning',
    info: 'text-muted-foreground',
    debug: 'text-muted-foreground/70',
};

/** The job's raw event log: newest last, filterable by level and text. No folding, no interpretation. */
export function LogsPanel({ events }: { events: readonly JobEvent[] }) {
    const [level, setLevel] = useState<Level>('all');
    const [query, setQuery] = useState('');
    const [raw, setRaw] = useState(false);
    const shown = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return events.filter((event) => (level === 'all' || event.level === level) && (!needle || `${event.type} ${event.message ?? ''}`.toLowerCase().includes(needle)));
    }, [events, level, query]);
    const filtered = level !== 'all' || query.trim() !== '';

    return (
        <section className="grid min-w-0 gap-2" aria-label="Job logs">
            <div className="flex flex-wrap items-center gap-2">
                <ScrollTextIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Logs</h3>
                <span className="text-[11px] text-muted-foreground tabular-nums">{shown.length} of {events.length} events</span>
                <div className="relative ml-auto min-w-40 flex-1 sm:max-w-64">
                    <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input className="h-8 pl-7" type="search" placeholder="Filter events" aria-label="Filter events" value={query} onChange={(event) => setQuery(event.target.value)} />
                </div>
                <div className="flex flex-wrap gap-1" role="group" aria-label="Event level">
                    {LEVELS.map((entry) => (
                        <button
                            key={entry}
                            type="button"
                            aria-pressed={level === entry}
                            className={cn('rounded-md border px-2 py-1 text-[11px] capitalize outline-none focus-visible:ring-2 focus-visible:ring-ring', level === entry ? 'border-primary bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-muted/60')}
                            onClick={() => setLevel(entry)}
                        >
                            {entry}
                        </button>
                    ))}
                </div>
                <Button size="xs" variant={raw ? 'default' : 'outline'} aria-pressed={raw} title="Show raw event type identifiers" onClick={() => setRaw((value) => !value)}>Raw names</Button>
            </div>
            {!events.length ? (
                <EmptyState icon={<ScrollTextIcon />} title="No logs kept" action={<Button size="xs" variant="outline" onClick={() => window.location.reload()}>Reload the job</Button>}>
                    The orchestrator and agent events for this job appear here as they happen.
                </EmptyState>
            ) : !shown.length ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                    Nothing matches this filter. <Button size="xs" variant="ghost" onClick={() => { setLevel('all'); setQuery(''); }}>Clear the filter</Button>
                </p>
            ) : (
                <ol className="max-h-[calc(100dvh-16rem)] min-w-0 overflow-auto rounded-md border bg-muted/10 font-mono text-[11px]">
                    {shown.map((event) => (
                        <li key={event.id} className="grid min-w-0 grid-cols-[4rem_3.5rem_minmax(0,1fr)] items-start gap-2 border-b px-2 py-1 last:border-b-0 hover:bg-muted/30 sm:grid-cols-[5.25rem_4.5rem_minmax(0,1fr)]">
                            <time dateTime={event.createdAt} className="truncate text-muted-foreground tabular-nums" title={event.createdAt}>{new Date(event.createdAt).toLocaleTimeString(undefined, { hour12: false })}</time>
                            <span className="flex min-w-0 items-center gap-1">
                                <Badge variant="outline" className={cn('h-4 shrink-0 px-1 text-[9px] font-normal', TONE[event.level])}>{event.level}</Badge>
                                <span className="truncate text-muted-foreground tabular-nums">#{event.seq}</span>
                            </span>
                            <span className="min-w-0 break-words">
                                <span className="text-foreground">{raw ? event.type : eventLabel(event.type, event.level)}</span>
                                {event.message ? <span className="text-muted-foreground"> · {event.message}</span> : null}
                            </span>
                        </li>
                    ))}
                </ol>
            )}
        </section>
    );
}
