import { BugIcon, GitForkIcon, InboxIcon, ListChecksIcon, PanelRightCloseIcon, PanelRightOpenIcon, PuzzleIcon, ScrollTextIcon, WorkflowIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { ChildSession } from '@/components/session-chat';
import { InboxPanel, PairModePanel, ReviewCommentsPanel, RunPanel, useInbox } from '@/components/session/hitl';
import { SubAgentsPanel } from '@/components/session/subagents';
import type { TranscriptController } from '@/components/session/transcript-controller';
import { useNow, type JobDetail, type JobSessionData } from '@/components/session/use-job-session';
import { derivePlan } from '@/lib/job-view';
import { useAuth } from '@/lib/auth';
import { TERMINAL_STATES } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AgentTree } from './agent-tree';
import { DiscussedInAssistant } from './discussed';
import { DiffAnnotationsPanel } from './diff-review';
import { JobBulkActions } from './job-bulk-actions';
import { JobPrivateNote } from './job-pin';
import { ExtensionPanels, useJobPanels } from './extension-panels';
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

export type RailTab = 'overview' | 'inbox' | 'flow' | 'plan' | 'agents' | 'panels' | 'debug';

export const RAIL_TABS: Array<{ id: RailTab; label: string; icon: typeof InboxIcon }> = [
    { id: 'overview', label: 'More', icon: ScrollTextIcon },
    { id: 'inbox', label: 'Inbox', icon: InboxIcon },
    { id: 'flow', label: 'Flow', icon: WorkflowIcon },
    { id: 'plan', label: 'Plan', icon: ListChecksIcon },
    { id: 'agents', label: 'Sub-agents', icon: GitForkIcon },
    { id: 'panels', label: 'Panels', icon: PuzzleIcon },
    { id: 'debug', label: 'Debug', icon: BugIcon },
];

/** The tab badges: what is in each tab, hidden when there is nothing. */
export function useRailCounts(job: JobDetail, data: JobSessionData) {
    const panels = useJobPanels();
    const plan = derivePlan(data.session);
    const inbox = useInbox(job.id, data.accessRequests);
    return {
        panels: panels.data ?? [],
        counts: {
            overview: 0,
            inbox: inbox.pending.length || '',
            flow: '',
            plan: plan ? `${plan.done}/${plan.total}` : '',
            agents: data.children.length || '',
            panels: panels.data?.length || '',
            debug: '',
        } as Record<RailTab, number | string>,
        pendingAccess: data.accessRequests.some((request) => request.status === 'pending'),
        jobId: job.id,
    };
}

/**
 * The right rail: the supplementary panels that do not belong to the run's evidence tabs (inbox, plan, agents, extensions,
 * a true debugger). The run itself and the evidence live in the page's own tabs, so the rail no longer repeats them.
 */
export function Rail({ job, data, controller, tab, onTab, collapsed, onCollapsed, className }: {
    job: JobDetail;
    data: JobSessionData;
    controller: TranscriptController;
    tab: RailTab;
    onTab: (tab: RailTab) => void;
    collapsed: boolean;
    onCollapsed: (value: boolean) => void;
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
                                {counts[entry.id] ? <Badge variant={entry.id === 'inbox' ? 'destructive' : 'secondary'} className="h-4 min-w-4 px-1 text-[10px]">{counts[entry.id]}</Badge> : null}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                    <Tip label="Hide the side panel"><Button size="icon-sm" variant="ghost" aria-label="Hide the side panel" onClick={() => onCollapsed(true)}><PanelRightCloseIcon /></Button></Tip>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 scrollbar-thin">
                    <TabsContent value="overview" className="grid gap-5">
                        {hasEscalation ? <AgentNeedsHelp session={session} /> : null}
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
