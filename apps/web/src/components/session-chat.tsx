import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { changeTotals } from '@/lib/session';
import { cn } from '@/lib/utils';
import { TERMINAL_STATES } from '@/lib/format';
import { AccessPanel } from './session/access';
import { ChangesPanel, PromptPanel, TimelinePanel } from './session/panels';
import { SubAgentsPanel, childStats } from './session/subagents';
import { SummaryHeader } from './session/summary';
import { Transcript } from './session/transcript';
import { useTranscriptController } from './session/transcript-controller';
import { useJobSession, useNow, type JobDetail, type JobSessionData } from './session/use-job-session';

function Count({ n, warn }: { n: number; warn?: boolean }) {
    return n ? <Badge variant={warn ? 'destructive' : 'secondary'} className="ml-1 h-4 min-w-4 px-1 text-[10px]">{n}</Badge> : null;
}

/** A sub-agent's own session, fetched only while its row is open. */
export function ChildSession({ childId }: { childId: string }) {
    const data = useJobSession(childId);
    if (!data.job) return <Skeleton className="h-40" />;
    return <SessionView data={data} job={data.job} variant="stacked" nested />;
}

/**
 * One agent job's record: summary, transcript, and side panels. `split` puts the panels beside the transcript on
 * desktop; `stacked` (sheet, sub-agent) puts them below. Writes (answer, access decisions) follow the viewer's role.
 */
export function SessionView({ data, job, variant = 'split', nested = false }: { data: JobSessionData; job: JobDetail; variant?: 'split' | 'stacked'; nested?: boolean }) {
    const { session, events, accessRequests, children, live, sessionLive } = data;
    const anyLive = live || children.some((child) => !TERMINAL_STATES.includes(child.state));
    const now = useNow(anyLive);
    const stats = childStats(children);
    const totals = changeTotals(session.changes);
    const pending = accessRequests.filter((request) => request.status === 'pending').length;
    const split = variant === 'split';
    const controller = useTranscriptController(session, sessionLive);

    return (
        <div className="grid gap-3">
            <SummaryHeader job={job} session={session} live={sessionLive} now={now} childStats={stats} className={nested ? 'static' : undefined} />
            <div className={cn('grid items-start gap-3', split && 'lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]')}>
                <Transcript job={job} session={session} live={sessionLive} accessRequests={accessRequests} controller={controller} className={nested ? 'h-[50vh]' : split ? 'h-[70vh] min-h-96' : 'h-[60vh] min-h-80'} />
                <Tabs defaultValue="timeline" className="min-w-0 gap-2 rounded-lg border bg-card p-2">
                    <TabsList className="w-full justify-start overflow-x-auto scrollbar-none">
                        <TabsTrigger className="flex-none px-3" value="timeline">Timeline</TabsTrigger>
                        <TabsTrigger className="flex-none px-3" value="changes">Changes<Count n={totals.files} /></TabsTrigger>
                        <TabsTrigger className="flex-none px-3" value="subagents">Sub-agents<Count n={children.length} /></TabsTrigger>
                        <TabsTrigger className="flex-none px-3" value="access">Access<Count n={pending} warn /></TabsTrigger>
                        <TabsTrigger className="flex-none px-3" value="prompt">Prompt</TabsTrigger>
                    </TabsList>
                    <div className={cn('overflow-y-auto scrollbar-thin px-1', nested ? 'max-h-[50vh]' : 'max-h-[60vh]', split && 'lg:max-h-[calc(70vh-3.5rem)]')}>
                        <TabsContent value="timeline"><TimelinePanel events={events} now={now} /></TabsContent>
                        <TabsContent value="changes"><ChangesPanel changes={session.changes} job={job} /></TabsContent>
                        <TabsContent value="subagents">
                            <SubAgentsPanel children={children} session={session} now={now} renderSession={(child) => <ChildSession childId={child.id} />} />
                        </TabsContent>
                        <TabsContent value="access"><AccessPanel requests={accessRequests} session={session} /></TabsContent>
                        <TabsContent value="prompt"><PromptPanel prompt={session.task ?? job.prompt} /></TabsContent>
                    </div>
                </Tabs>
            </div>
        </div>
    );
}
