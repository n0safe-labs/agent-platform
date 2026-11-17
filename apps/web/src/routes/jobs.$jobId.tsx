import { useEffect, useRef, useState } from 'react';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice } from '@/components/app/kit';
import type { ConnectionState } from '@/components/app/data-source';
import { ArtifactPreviewPanel } from '@/components/job/artifact-preview';
import { ChecksPanel } from '@/components/job/checks-panel';
import { EventNotes } from '@/components/job/event-notes';
import { JobChangesTab, JobCompareTab, JobCostTab, JobDetailsTab } from '@/components/job/job-detail-tabs';
import { JobHeader } from '@/components/job/job-header';
import { JobActions } from '@/components/job/quick-actions';
import { JobTabBar } from '@/components/job/job-tabs';
import { JobTimeline } from '@/components/job/job-timeline';
import { useJobStreamMonitor } from '@/components/job/live-connection';
import { Rail, RAIL_TABS, useRailCounts, type RailTab } from '@/components/job/rail';
import { RetrySchedule } from '@/components/job/retry-schedule';
import { useJobShortcuts } from '@/components/job/use-shortcuts';
import { useInbox } from '@/components/session/hitl';
import { Transcript } from '@/components/session/transcript';
import { useTranscriptController } from '@/components/session/transcript-controller';
import { useJobSession, type JobDetail } from '@/components/session/use-job-session';
import { jobQuestion, openAssistant } from '@/lib/assistant';
import { useAuth } from '@/lib/auth';
import { deriveFiles } from '@/lib/job-view';
import { pinEvent, readEventPins, unpinEvent, type EventPin } from '@/lib/job-event-notes';
import type { JobEvent } from '@/lib/session';
import { anchorForEvent } from '@/lib/job-search';
import { tabCount, tabForKey, tabFromSearch, tabSearch, type JobTab } from '@/lib/job-tabs';
import { timelineFiltersFromSearch, timelineSearch, type TimelineSearch } from '@/lib/job-timeline';
import { checkOutcomes } from '@/components/job/compare/model';
import { cn } from '@/lib/utils';

export type JobSearch = { tab?: JobTab; event?: string; at?: string; tool?: string } & TimelineSearch;

export const Route = createFileRoute('/jobs/$jobId')({
    validateSearch: (search: Record<string, unknown>): JobSearch => ({
        ...tabSearch(tabFromSearch(search)),
        ...(typeof search.event === 'string' ? { event: search.event.slice(0, 100) } : {}),
        ...(typeof search.at === 'string' ? { at: search.at.slice(0, 40) } : {}),
        ...(typeof search.tool === 'string' ? { tool: search.tool.slice(0, 100) } : {}),
        ...timelineSearch(timelineFiltersFromSearch(search)),
    }),
    head: () => ({ meta: [{ title: 'Job · Agent Platform' }] }),
    component: JobDetailPage,
});


const RAIL_KEY = 'job-rail-collapsed';
const RAIL_TAB_KEY = 'job-rail-tab';
const readCollapsed = () => {
    try {
        return window.localStorage.getItem(RAIL_KEY) === '1';
    } catch {
        return false;
    }
};
/** The last rail tab the person used, so switching between jobs keeps the same lens. */
const readRailTab = (): RailTab => {
    try {
        const stored = window.localStorage.getItem(RAIL_TAB_KEY);
        return RAIL_TABS.some((entry) => entry.id === stored) ? (stored as RailTab) : 'overview';
    } catch {
        return 'overview';
    }
};

type MobileView = 'session' | RailTab;

/** The stream's "complete" is the header badge's "finished"; the rest line up one to one. */
const connectionOf = (status: ReturnType<typeof useJobStreamMonitor>['status']): ConnectionState => (status === 'complete' ? 'finished' : status);

/**
 * The job page: one header (outcome, state, repository, duration, cost, one primary action), one tab strip for the run and
 * its evidence, and the transcript as the main column. The rail keeps only the supplementary panels the tabs do not own.
 */
function JobDetailPage() {
    const { jobId } = Route.useParams();
    const search = Route.useSearch();
    const { tab: searchTab, event: searchEvent, at: searchAt, tool: searchTool } = search;
    const timelineFilters = timelineFiltersFromSearch(search);
    const navigate = useNavigate();
    const tab = searchTab ?? 'session';
    // A tab change is a history entry, so Back and Forward walk the lenses (and the browser's back button matches).
    const goTab = (next: JobTab) => {
        if (next === tab) return;
        void navigate({ to: '/jobs/$jobId', params: { jobId }, search: tabSearch(next) });
    };
    const changeTimeline = (next: ReturnType<typeof timelineFiltersFromSearch>) => {
        void navigate({ to: '/jobs/$jobId', params: { jobId }, search: { ...tabSearch('logs'), ...timelineSearch(next) } });
    };
    const { canWrite } = useAuth();
    const [mounted, setMounted] = useState(false);
    const [collapsed, setCollapsedState] = useState(false);
    const [railTab, setRailTab] = useState<RailTab>('overview');
    const [mobileView, setMobileView] = useState<MobileView>('session');
    const [tellOpen, setTellOpen] = useState(false);
    const [helpOpen, setHelpOpen] = useState(false);
    const [pins, setPins] = useState<EventPin[]>([]);
    const transcriptBox = useRef<HTMLDivElement>(null);
    const jobRef = useRef<JobDetail | null>(null);
    useEffect(() => {
        setMounted(true);
        setCollapsedState(readCollapsed());
        setRailTab(readRailTab());
    }, []);
    useEffect(() => setPins(readEventPins(jobId)), [jobId]);
    const setCollapsed = (value: boolean) => {
        setCollapsedState(value);
        try {
            window.localStorage.setItem(RAIL_KEY, value ? '1' : '0');
        } catch {
            // Remembering the choice is a convenience.
        }
    };

    const data = useJobSession(jobId, mounted);
    const { jobQuery, eventsQuery, session, sessionLive, accessRequests, parent, events, children } = data;
    // Real stream health for the header badge: the session hook does not expose it, the monitor watches the same SSE.
    const stream = useJobStreamMonitor(jobId, data.live);
    const refreshAll = async () => {
        await Promise.all([jobQuery.refetch(), eventsQuery.refetch()]);
    };
    const controller = useTranscriptController(session, sessionLive);
    const inbox = useInbox(jobId, accessRequests);
    const jumpedTo = useRef<string | null>(null);

    // A global search opens this page with the event it matched; once the transcript has rows, open that row.
    useEffect(() => {
        if (!searchEvent || !session.items.length) return;
        const key = `${searchEvent}|${searchTool ?? ''}|${searchAt ?? ''}`;
        if (jumpedTo.current === key) return;
        const domId = anchorForEvent(session.items, { eventId: searchEvent, toolCallId: searchTool, at: searchAt });
        if (!domId) return;
        jumpedTo.current = key;
        controller.jumpTo(domId);
    }, [searchEvent, searchTool, searchAt, session.items, controller]);

    // 1-8 switch the job's lens without stealing keys from a field the person is typing in.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return;
            const next = tabForKey(event.key, event.ctrlKey, event.metaKey, event.altKey);
            if (!next) return;
            event.preventDefault();
            if (next !== tab) void navigate({ to: '/jobs/$jobId', params: { jobId }, search: tabSearch(next) });
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [jobId, navigate, tab]);

    const showSession = () => {
        setMobileView('session');
        if (tab !== 'session') goTab('session');
        setTimeout(() => transcriptBox.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
    };
    const toggleEventPin = (event: JobEvent) => {
        setPins((current) => (current.some((pin) => pin.eventId === event.id) ? unpinEvent(jobId, event.id) : pinEvent(jobId, event)));
    };
    useJobShortcuts({
        follow: () => { if (sessionLive) controller.setFollow(!controller.follow); },
        search: () => { setMobileView('session'); setTimeout(controller.focusSearch, 0); },
        error: (dir) => { setMobileView('session'); controller.nextError(dir); },
        ask: () => { if (jobRef.current) openAssistant({ prompt: jobQuestion(jobRef.current) }); },
        help: () => setHelpOpen(true),
        // y/n only decide while the Inbox is the visible lens: no accidental denial from the transcript.
        approve: () => { if (canWrite && railTab === 'inbox') inbox.decideFirst(true); },
        deny: () => { if (canWrite && railTab === 'inbox') inbox.decideFirst(false); },
        step: (dir) => { setMobileView('session'); controller.nextStep(dir); },
    });

    if (!mounted || jobQuery.isLoading) return (
        <div className="flex h-[calc(100dvh-5rem)] flex-col gap-4 overflow-hidden md:h-[calc(100dvh-4rem)]">
            <Skeleton className="h-8 w-80 max-w-full shrink-0" />
            <Skeleton className="h-6 w-1/2 shrink-0" />
            <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]"><Skeleton className="h-full" /><Skeleton className="h-full" /></div>
        </div>
    );
    if (jobQuery.error) {
        return (
            <Notice tone="err" title="Could not load this job">
                {jobQuery.error.message}
                <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => void jobQuery.refetch()}>Retry</Button>
                    <Button asChild size="sm" variant="outline"><Link to="/">Back to jobs</Link></Button>
                </div>
            </Notice>
        );
    }
    const job = jobQuery.data?.job;
    if (!job) return <Notice tone="err" title="Job not found">This job does not exist, or it was removed. <Link to="/" className="underline underline-offset-4">Back to jobs →</Link></Notice>;
    jobRef.current = job;

    const waitingForAccess = job.state === 'WAITING_FOR_INPUT' && accessRequests.some((request) => request.status === 'pending');
    const onTab = (next: RailTab) => {
        setRailTab(next);
        setMobileView(next);
        try {
            window.localStorage.setItem(RAIL_TAB_KEY, next);
        } catch {
            // Remembering the lens is a convenience.
        }
    };

    const tabCounts = {
        session: '' as const,
        changes: tabCount(deriveFiles(session).changed.length),
        checks: tabCount(checkOutcomes(job).length),
        logs: tabCount(events.length),
        artifacts: '' as const,
        cost: '' as const,
        compare: '' as const,
        details: '' as const,
    };

    // One screen: the header stays put and only the current tab's content scrolls inside its own card.
    return (
        <div className="flex h-[calc(100dvh-5rem)] flex-col gap-3 overflow-hidden md:h-[calc(100dvh-4rem)]">
            <JobHeader
                job={job}
                parent={parent}
                session={session}
                sessionLive={sessionLive}
                subAgents={children}
                connection={{ state: connectionOf(stream.status), lastEventAt: stream.lastEventAt ? new Date(stream.lastEventAt).toISOString() : null }}
                onOpenSubAgents={() => { if (collapsed) setCollapsed(false); onTab('agents'); }}
                actions={
                    <JobActions
                        job={job}
                        session={session}
                        canWrite={canWrite}
                        controller={controller}
                        pendingApprovals={inbox.pending.length}
                        onOpenSession={showSession}
                        onOpenInbox={() => { if (collapsed) setCollapsed(false); onTab('inbox'); }}
                        onOpenTab={goTab}
                        onRefresh={refreshAll}
                        tellOpen={tellOpen}
                        onTellOpenChange={setTellOpen}
                        helpOpen={helpOpen}
                        onHelpOpenChange={setHelpOpen}
                    />
                }
            />

            <JobTabBar tab={tab} onTab={goTab} counts={tabCounts} />

            {waitingForAccess ? (
                <Notice tone="warn" title="The agent needs access to more repositories">An administrator must decide before it continues. The requests are in the session and under Inbox.</Notice>
            ) : job.state === 'WAITING_FOR_INPUT' ? (
                <Notice tone="warn" title="The agent needs more information">Answer in the session and the job continues with a fresh worker.</Notice>
            ) : null}
            <RetrySchedule job={job} canWrite={canWrite} />
            {eventsQuery.isError ? (
                <Notice tone="err" title="Could not load the session">
                    {eventsQuery.error.message} <Button size="xs" variant="outline" onClick={() => void eventsQuery.refetch()}>Retry</Button>
                </Notice>
            ) : null}

            {tab === 'session' ? (
                <div className={cn('grid min-h-0 flex-1 gap-4', collapsed ? 'lg:grid-cols-[minmax(0,1fr)_3rem]' : 'lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_26rem]')}>
                    <div ref={transcriptBox} className={cn('min-h-0 min-w-0', mobileView !== 'session' && 'max-lg:hidden')}>
                        <Transcript job={job} session={session} live={sessionLive} accessRequests={accessRequests} controller={controller} loading={eventsQuery.isLoading} className="h-full min-h-0" />
                    </div>
                    <div className={cn('min-h-0 min-w-0', mobileView === 'session' && 'max-lg:hidden')}>
                        <Rail job={job} data={data} controller={controller} tab={railTab} onTab={onTab} collapsed={collapsed} onCollapsed={setCollapsed} />
                    </div>
                </div>
            ) : (
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 scrollbar-thin">
                    {tab === 'changes' ? (
                        <JobChangesTab job={job} session={session} controller={controller} />
                    ) : tab === 'checks' ? (
                        <div className="pb-4"><ChecksPanel job={job} session={session} /></div>
                    ) : tab === 'logs' ? (
                        <div className="grid gap-4 pb-4">
                            <EventNotes jobId={job.id} events={events} pins={pins} onChange={setPins} />
                            <JobTimeline events={events} filters={timelineFilters} onChange={changeTimeline} pinnedIds={new Set(pins.map((pin) => pin.eventId))} onTogglePin={toggleEventPin} />
                        </div>
                    ) : tab === 'artifacts' ? (
                        <div className="pb-4"><ArtifactPreviewPanel jobId={job.id} /></div>
                    ) : tab === 'cost' ? (
                        <JobCostTab job={job} session={session} canWrite={canWrite} />
                    ) : tab === 'compare' ? (
                        <JobCompareTab job={job} parent={parent} />
                    ) : (
                        <JobDetailsTab job={job} session={session} />
                    )}
                </div>
            )}

            {tab === 'session' ? <MobileBar view={mobileView} onView={(view) => (view === 'session' ? setMobileView('session') : onTab(view))} job={job} data={data} /> : null}
        </div>
    );
}


/** The rail's tabs for narrow screens: the bottom row of the job screen, so the page itself never scrolls. */
function MobileBar({ view, onView, job, data }: { view: MobileView; onView: (view: MobileView) => void; job: Parameters<typeof useRailCounts>[0]; data: Parameters<typeof useRailCounts>[1] }) {
    const { panels, counts } = useRailCounts(job, data);
    const tabs = RAIL_TABS.filter((entry) => entry.id !== 'panels' || panels.length);
    return (
        <nav aria-label="Job sections" className="flex shrink-0 rounded-lg border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
            {[{ id: 'session' as const, label: 'Session', icon: null }, ...tabs].map((entry) => {
                const count = entry.id === 'session' ? (data.session.toolErrors || '') : counts[entry.id];
                return (
                    <button
                        key={entry.id}
                        type="button"
                        aria-current={view === entry.id ? 'page' : undefined}
                        className={cn('relative flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-1.5 text-[10px] font-medium outline-none focus-visible:bg-muted', view === entry.id ? 'text-primary' : 'text-muted-foreground')}
                        onClick={() => onView(entry.id)}
                    >
                        {entry.icon ? <entry.icon className="size-4" aria-hidden="true" /> : <span className="size-4 text-center text-sm leading-4" aria-hidden="true">≡</span>}
                        <span className="max-w-full truncate">{entry.label}</span>
                        {count ? <span className={cn('absolute right-1/4 top-0.5 min-w-4 rounded-full px-1 text-center text-[9px] tabular-nums', entry.id === 'session' ? 'bg-destructive text-white' : 'bg-secondary text-secondary-foreground')}>{count}</span> : null}
                    </button>
                );
            })}
        </nav>
    );
}
