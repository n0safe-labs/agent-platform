/**
 * Timeline filters for the job's raw event log: by tool, by phase, errors only, and free text. Pure, so the matching,
 * the counts and the URL round-trip are tested without a browser.
 */
import type { JobEvent } from './session';

export interface TimelineFilters {
    tool: string;
    phase: string;
    errors: boolean;
    query: string;
}

export const EMPTY_TIMELINE_FILTERS: TimelineFilters = { tool: '', phase: '', errors: false, query: '' };

export type TimelineSearch = { tlt?: string; tlp?: string; ter?: '1'; tq?: string };

/** Read the filters from the job page's search object; malformed or empty values mean "everything". */
export function timelineFiltersFromSearch(search: Record<string, unknown>): TimelineFilters {
    const one = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
    return {
        tool: one(search.tlt, 120),
        phase: one(search.tlp, 40),
        errors: search.ter === '1' || search.ter === 1 || search.ter === true,
        query: one(search.tq, 120),
    };
}

/** Only the filters that narrow the list go into the URL, so a clean timeline keeps the URL clean. */
export function timelineSearch(filters: TimelineFilters): TimelineSearch {
    return {
        ...(filters.tool ? { tlt: filters.tool } : {}),
        ...(filters.phase ? { tlp: filters.phase } : {}),
        ...(filters.errors ? { ter: '1' as const } : {}),
        ...(filters.query ? { tq: filters.query } : {}),
    };
}

export const isTimelineFiltered = (filters: TimelineFilters): boolean => Boolean(filters.tool || filters.phase || filters.errors || filters.query);

const payloadText = (event: Pick<JobEvent, 'payload'>, key: string): string => {
    const value = event.payload?.[key];
    return typeof value === 'string' ? value : '';
};

/** The tool an event belongs to: tool lifecycle events carry its name; other events have none. */
export function eventTool(event: Pick<JobEvent, 'type' | 'payload'>): string {
    if (!event.type.startsWith('agent.tool')) return '';
    return payloadText(event, 'toolName') || payloadText(event, 'name') || 'tool';
}

/** The phase is the event family before the first dot: `job`, `agent`, `publication`, `review`… */
export function eventPhase(event: Pick<JobEvent, 'type'>): string {
    return event.type.split('.')[0] ?? 'event';
}

export type TimelineOption = { value: string; label: string; count: number };

export type TimelineCounts = {
    total: number;
    shown: number;
    errors: number;
    tools: TimelineOption[];
    phases: TimelineOption[];
};

const tally = (values: readonly string[]): TimelineOption[] => {
    const counts = new Map<string, number>();
    for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts.entries()].map(([value, count]) => ({ value, label: value, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};

/** The filter options, each with how many events it would show. Counts ignore the filter they describe. */
export function timelineCounts(events: readonly JobEvent[], filters: TimelineFilters = EMPTY_TIMELINE_FILTERS): TimelineCounts {
    const needle = filters.query.trim().toLowerCase();
    const textMatches = (event: JobEvent) => !needle || `${event.type} ${event.message ?? ''}`.toLowerCase().includes(needle);
    const base = events.filter(textMatches);
    return {
        total: events.length,
        shown: filterTimeline(events, filters).length,
        errors: events.filter((event) => event.level === 'error').length,
        tools: tally(base.filter((event) => !filters.phase || eventPhase(event) === filters.phase).map(eventTool)),
        phases: tally(base.filter((event) => !filters.tool || eventTool(event) === filters.tool).map(eventPhase)),
    };
}

export function filterTimeline(events: readonly JobEvent[], filters: TimelineFilters): JobEvent[] {
    const needle = filters.query.trim().toLowerCase();
    return events.filter((event) => {
        if (filters.errors && event.level !== 'error') return false;
        if (filters.tool && eventTool(event) !== filters.tool) return false;
        if (filters.phase && eventPhase(event) !== filters.phase) return false;
        if (needle && !`${event.type} ${event.message ?? ''}`.toLowerCase().includes(needle)) return false;
        return true;
    });
}
