import { describe, expect, it } from 'vitest';
import { EMPTY_TIMELINE_FILTERS, eventPhase, eventTool, filterTimeline, isTimelineFiltered, timelineCounts, timelineFiltersFromSearch, timelineSearch } from './job-timeline';
import type { JobEvent } from './session';

const event = (overrides: Partial<JobEvent> & Pick<JobEvent, 'seq' | 'type'>): JobEvent => ({
    id: `e-${overrides.seq}`,
    level: 'info',
    message: null,
    payload: null,
    createdAt: '2026-01-02T03:04:05.000Z',
    ...overrides,
});

const events: JobEvent[] = [
    event({ seq: 1, type: 'job.queued' }),
    event({ seq: 2, type: 'agent.tool.started', payload: { toolName: 'read_file', toolCallId: 'a' } }),
    event({ seq: 3, type: 'agent.tool.completed', payload: { toolName: 'read_file', toolCallId: 'a' } }),
    event({ seq: 4, type: 'agent.tool.completed', level: 'error', message: 'grep exploded', payload: { toolName: 'grep' } }),
    event({ seq: 5, type: 'publication.pushed', message: 'branch ready' }),
];

describe('timeline filters', () => {
    it('reads tools and phases from the event type', () => {
        expect(events.map(eventTool)).toEqual(['', 'read_file', 'read_file', 'grep', '']);
        expect(events.map(eventPhase)).toEqual(['job', 'agent', 'agent', 'agent', 'publication']);
    });

    it('filters by tool, phase, errors and text together', () => {
        expect(filterTimeline(events, { ...EMPTY_TIMELINE_FILTERS, tool: 'read_file' }).map((entry) => entry.seq)).toEqual([2, 3]);
        expect(filterTimeline(events, { ...EMPTY_TIMELINE_FILTERS, phase: 'publication' }).map((entry) => entry.seq)).toEqual([5]);
        expect(filterTimeline(events, { ...EMPTY_TIMELINE_FILTERS, errors: true }).map((entry) => entry.seq)).toEqual([4]);
        expect(filterTimeline(events, { ...EMPTY_TIMELINE_FILTERS, query: 'BRANCH' }).map((entry) => entry.seq)).toEqual([5]);
        expect(filterTimeline(events, { ...EMPTY_TIMELINE_FILTERS, tool: 'grep', errors: true, query: 'exploded' }).map((entry) => entry.seq)).toEqual([4]);
    });

    it('counts options, leaving out the filter they describe', () => {
        const counts = timelineCounts(events);
        expect(counts.total).toBe(5);
        expect(counts.shown).toBe(5);
        expect(counts.errors).toBe(1);
        expect(counts.tools).toEqual([
            { value: 'read_file', label: 'read_file', count: 2 },
            { value: 'grep', label: 'grep', count: 1 },
        ]);
        expect(counts.phases).toEqual([
            { value: 'agent', label: 'agent', count: 3 },
            { value: 'job', label: 'job', count: 1 },
            { value: 'publication', label: 'publication', count: 1 },
        ]);
        // Each list ignores its own filter: choosing a tool leaves the tool counts whole but narrows the phases.
        const narrowed = timelineCounts(events, { ...EMPTY_TIMELINE_FILTERS, tool: 'grep' });
        expect(narrowed.tools).toHaveLength(2);
        expect(narrowed.phases).toEqual([{ value: 'agent', label: 'agent', count: 1 }]);
    });

    it('round-trips through the URL and ignores junk', () => {
        const filters = { tool: 'grep', phase: 'agent', errors: true, query: 'boom' };
        expect(timelineSearch(filters)).toEqual({ tlt: 'grep', tlp: 'agent', ter: '1', tq: 'boom' });
        expect(timelineFiltersFromSearch({ ...timelineSearch(filters), ter: '1' })).toEqual(filters);
        expect(timelineFiltersFromSearch({ tlt: 4, tlp: '', ter: 'yes' })).toEqual(EMPTY_TIMELINE_FILTERS);
        expect(isTimelineFiltered(EMPTY_TIMELINE_FILTERS)).toBe(false);
        expect(timelineSearch(EMPTY_TIMELINE_FILTERS)).toEqual({});
    });
});
