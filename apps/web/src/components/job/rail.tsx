import { Link } from '@tanstack/react-router';
import { ActivityIcon, BugIcon, GitForkIcon, InboxIcon, ListChecksIcon, FilesIcon, LayoutPanelLeftIcon, PanelRightCloseIcon, PanelRightOpenIcon, PuzzleIcon, ScrollTextIcon, WorkflowIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { ChildSession } from '@/components/session-chat';
import { JobOutcome } from '@/components/job-outcome';
import { InboxPanel, PairModePanel, ReviewCommentsPanel, RunPanel, useInbox } from '@/components/session/hitl';
import { SubAgentsPanel } from '@/components/session/subagents';
import type { TranscriptController } from '@/components/session/transcript-controller';
import { useNow, type JobDetail, type JobSessionData } from '@/components/session/use-job-session';
import { KeyValue } from '@/components/app/kit';
import { derivePlan, deriveFiles } from '@/lib/job-view';
import { useAuth } from '@/lib/auth';
import { TERMINAL_STATES, relativeTime, TRIGGER_LABEL } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ActivityPanel } from './activity-panel';
import { AgentTree } from './agent-tree';
import { CommandCenter } from './command-center';
import { DiscussedInAssistant } from './discussed';
import { DiffAnnotationsPanel } from './diff-review';
import { JobBulkActions } from './job-bulk-actions';
import { JobPrivateNote } from './job-pin';
import { ExtensionPanels, useJobPanels } from './extension-panels';
import { ReviewFilesPanel } from './review-files-panel';
import { FlowPanel } from './flow-panel';
import { MemoryCitations } from './memory-citations';
import { JobDock } from './job-dock';
import { PlanPanel } from './plan-panel';
import { AgentContextBudget, contextBudgetOf } from './agent-context-budget';
import { AgentNeedsHelp, needsHelpOf } from './agent-needs-help';
import { AgentRuntimeLimits, runtimeLimitsOf } from './agent-runtime-limits';
import { AgentPlanGraph, planGraphOf } from './agent-plan-graph';
import { AgentDryRun, AgentSelfCritique, hasDryRun, hasSelfCritique } from './agent-runtime-evidence';
import { BranchPanel, CostBreakerPanel, CrossAgentTracePanel, FailureAutopsyPanel, JobDependenciesPanel } from './observability-panels';
import { Tip } from './tip';

export type RailTab = 'overview' | 'inbox' | 'flow' | 'plan' | 'files' | 'activity' | 'agents' | 'panels' | 'debug';

export const RAIL_TABS: Array<{ id: RailTab; label: string; icon: typeof ActivityIcon }> = [
    { id: 'overview', label: 'Overview', icon: ScrollTextIcon },
    { id: 'inbox', label: 'Inbox', icon: InboxIcon },
    { id: 'flow', label: 'Flow', icon: WorkflowIcon },
    { id: 'plan', label: 'Plan', icon: ListChecksIcon },
    { id: 'files', label: 'Files', icon: FilesIcon },
    { id: 'activity', label: 'Activity', icon: ActivityIcon },
    { id: 'agents', label: 'Sub-agents', icon: GitForkIcon },
    { id: 'panels', label: 'Panels', icon: PuzzleIcon },
    { id: 'debug', label: 'Debug', icon: BugIcon },
];

/** The tab badges: what is in each tab, hidden when there is nothing. */
export function useRailCounts(job: JobDetail, data: JobSessionData) {
    const panels = useJobPanels();
    const plan = derivePlan(data.session);
    const files = deriveFiles(data.session);
    const inbox = useInbox(job.id, data.accessRequests);
    return {
        panels: panels.data ?? [],
        counts: {
            overview: 0,
            inbox: inbox.pending.length || '',
            flow: '',
            plan: plan ? `${plan.done}/${plan.total}` : '',
            files: files.changed.length || '',
            activity: data.accessRequests.filter((request) => request.status === 'pending').length || '',
            agents: data.children.length || '',
            panels: panels.data?.length || '',
            debug: '',
        } as Record<RailTab, number | string>,
        pendingAccess: data.accessRequests.some((request) => request.status === 'pending'),
        jobId: job.id,
    };
}

function Details({ job }: { job: JobDetail }) {
    const items: Array<[string, React.ReactNode]> = [
        ['Started', relativeTime(job.startedAt ?? job.createdAt)],
        ['Started by', `${job.triggerActor ?? '—'} · ${TRIGGER_LABEL[job.trigger] ?? job.trigger}`],
        ['Repository', job.repositoryFullName],
        ['Base', job.baseRef ? <code key="base">{job.baseRef}{job.baseSha ? `@${job.baseSha.slice(0, 7)}` : ''}</code> : '—'],
    ];
    if (job.originConversationId) {
        items.push(['Started from', <Link key="conversation" to="/chat" search={{ c: job.originConversationId }} className="underline underline-offset-4">Assistant conversation</Link>]);
    }
    return <KeyValue items={items} />;
}

/**
 * The right rail: overview, plan, files, activity, sub-agents and extension panels. Sticky and collapsible on wide screens; on
 * narrow screens its tab strip is hidden and the page's bottom bar picks the tab instead.
 */
export function Rail({ job, data, controller, tab, onTab, collapsed, onCollapsed, onOpenSession, onTell, className }: {
    job: JobDetail;
    data: JobSessionData;
    controller: TranscriptController;
    tab: RailTab;
    onTab: (tab: RailTab) => void;
    collapsed: boolean;
    onCollapsed: (value: boolean) => void;
    onOpenSession: () => void;
    onTell: () => void;
    className?: string;
}) {
    const { session, events, accessRequests, children, sessionLive, live } = data;
    const { canWrite, status } = useAuth();
    const user = status?.user;
    const { panels, counts } = useRailCounts(job, data);
    const anyLive = live || children.some((child) => !TERMINAL_STATES.includes(child.state));
    const hasPlanGraph = planGraphOf(session) !== null;
    const hasContextBudget = contextBudgetOf(session) !== null;
    const hasEscalation = needsHelpOf(session) !== null;
    const hasRuntimeLimits = runtimeLimitsOf(session) !== null;
    const hasCritique = hasSelfCritique(session);
    const hasDryRunPanel = hasDryRun(session);
    const now = useNow(anyLive);
    const tabs = RAIL_TABS.filter((entry) => entry.id !== 'panels' || panels.length);

    const strip = collapsed ? (
            <aside className={cn('hidden h-full w-12 flex-col items-center gap-1 overflow-y-auto rounded-lg border bg-card py-2 scrollbar-none lg:flex', className)} aria-label="Job details (collapsed)">
                <Tip label="Show the side panel"><Button size="icon-sm" variant="ghost" aria-label="Show the side panel" onClick={() => onCollapsed(false)}><PanelRightOpenIcon /></Button></Tip>
                {tabs.map((entry) => (
                    <Tip key={entry.id} label={entry.label}>
                        <Button size="icon-sm" variant="ghost" aria-label={entry.label} onClick={() => { onTab(entry.id); onCollapsed(false); }}><entry.icon />{counts[entry.id] ? <span className="sr-only">{counts[entry.id]}</span> : null}</Button>
                    </Tip>
                ))}
            </aside>
    ) : null;

    return (
        <>
        {strip}
        <aside className={cn('flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-card', collapsed && 'lg:hidden', className)} aria-label="Job details">
            <Tabs value={tab} onValueChange={(value) => onTab(value as RailTab)} className="flex min-h-0 flex-1 flex-col gap-0">
                <div className="flex items-center gap-1 border-b p-1.5 max-lg:hidden">
                    <TabsList className="min-w-0 flex-1 justify-start overflow-x-auto scrollbar-none">
                        {tabs.map((entry) => (
                            <TabsTrigger key={entry.id} value={entry.id} className="flex-none gap-1 px-2.5">
                                {entry.label}
                                {counts[entry.id] ? <Badge variant={entry.id === 'activity' ? 'destructive' : 'secondary'} className="h-4 min-w-4 px-1 text-[10px]">{counts[entry.id]}</Badge> : null}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                    <Tip label="Hide the side panel"><Button size="icon-sm" variant="ghost" aria-label="Hide the side panel" onClick={() => onCollapsed(true)}><PanelRightCloseIcon /></Button></Tip>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 scrollbar-thin">
                    <TabsContent value="overview" className="grid gap-5">
                        <CommandCenter job={job} data={data} onOpenSession={onOpenSession} />
                        {hasEscalation ? <AgentNeedsHelp session={session} /> : null}
                        <JobOutcome job={job} session={session} live={sessionLive} onOpenSession={onOpenSession} onTell={onTell} />
                        {hasPlanGraph ? <AgentPlanGraph job={job} session={session} controller={controller} /> : null}
                        {hasContextBudget ? <AgentContextBudget session={session} /> : null}
                        {hasRuntimeLimits ? <AgentRuntimeLimits session={session} /> : null}
                        {hasCritique || hasDryRunPanel ? (
                            <section className="grid gap-4" aria-label="Runtime evidence">
                                {hasCritique ? <AgentSelfCritique session={session} /> : null}
                                {hasDryRunPanel ? <AgentDryRun session={session} /> : null}
                            </section>
                        ) : null}
                        <DiffAnnotationsPanel jobId={job.id} job={job} />
                        <JobPrivateNote job={job} user={user?.login} />
                        <JobBulkActions job={job} children={children} parent={data.parent} session={session} canWrite={canWrite} />
                        <MemoryCitations jobId={job.id} />
                        <FailureAutopsyPanel jobId={job.id} state={job.state} />
                        <CostBreakerPanel jobId={job.id} state={job.state} canWrite={canWrite} />
                        <details className="rounded-md border px-3 py-2 text-sm">
                            <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground"><LayoutPanelLeftIcon className="size-3.5" />Details</summary>
                            <div className="pt-2"><Details job={job} /></div>
                        </details>
                        <DiscussedInAssistant jobId={job.id} />
                    </TabsContent>
                    <TabsContent value="inbox">
                        <div className="grid gap-5">
                            <InboxPanel jobId={job.id} session={session} accessRequests={accessRequests} controller={controller} />
                            <PairModePanel jobId={job.id} />
                            <ReviewCommentsPanel jobId={job.id} />
                        </div>
                    </TabsContent>
                    <TabsContent value="flow">
                        <div className="grid gap-5">
                            <CrossAgentTracePanel jobId={job.id} />
                            <BranchPanel job={job} events={events} />
                            <FlowPanel job={job} session={session} live={sessionLive} now={now} controller={controller} events={events} />
                        </div>
                    </TabsContent>
                    <TabsContent value="plan"><PlanPanel job={job} session={session} controller={controller} /></TabsContent>
                    <TabsContent value="files"><ReviewFilesPanel session={session} job={job} controller={controller} /></TabsContent>
                    <TabsContent value="activity"><ActivityPanel job={job} session={session} events={events} requests={accessRequests} now={now} /></TabsContent>
                    <TabsContent value="agents">
                        <div className="grid gap-5">
                            <JobDependenciesPanel jobId={job.id} canWrite={canWrite} />
                            <AgentTree job={job} parent={data.parent} children={children} events={events} />
                            <SubAgentsPanel children={children} session={session} now={now} renderSession={(child) => <ChildSession childId={child.id} />} />
                        </div>
                    </TabsContent>
                    {panels.length ? <TabsContent value="panels"><ExtensionPanels jobId={job.id} panels={panels} /></TabsContent> : null}
                    <TabsContent value="debug"><RunPanel jobId={job.id} session={session} controller={controller} /></TabsContent>
                </div>
            </Tabs>
            <JobDock children={children} events={events} />
        </aside>
        </>
    );
}
