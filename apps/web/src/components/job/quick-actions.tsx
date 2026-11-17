import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    ChevronsDownUpIcon,
    ChevronsUpDownIcon,
    CopyIcon,
    DownloadIcon,
    EllipsisIcon,
    ExternalLinkIcon,
    FileJsonIcon,
    GitBranchIcon,
    GitCompareArrowsIcon,
    GitPullRequestIcon,
    HistoryIcon,
    InboxIcon,
    KeyboardIcon,
    LinkIcon,
    ListOrderedIcon,
    MessageSquareTextIcon,
    PauseIcon,
    PlayIcon,
    RefreshCwIcon,
    RotateCcwIcon,
    SearchIcon,
    SparklesIcon,
    SquareIcon,
    TicketIcon,
    WrenchIcon,
} from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { toast } from '@/components/app/kit';
import { CopyMarkdown } from '@/components/session/copy-markdown';
import { RetryDialog } from '@/components/session/retry-dialog';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { TellAgent } from '@/components/tell-agent';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { jobQuestion, openAssistant } from '@/lib/assistant';
import { canExplainFailure, canHandOff, failureCopyText } from '@/lib/job-actions';
import type { JobTab } from '@/lib/job-tabs';
import { TERMINAL_STATES } from '@/lib/format';
import type { Session } from '@/lib/session';
import { exportFileName, exportJsonFileName, sessionToJson, sessionToMarkdown } from '@/lib/session-export';
import { ExportBundle } from './export-bundle';
import { HandoffDialog, useExplainFailure } from './failure-actions';
import { JobSubscriptions } from './job-subscriptions';
import { JobTemplateAction } from './job-template-dialog';
import { PinJobButton } from './job-pin';
import { SimilarAction } from './similar-action';
import { SpawnAction } from './spawn-action';
import { WatchButton } from './watch-button';
import { SHORTCUTS, useActionShortcuts } from './use-shortcuts';

function download(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const copyLink = () => navigator.clipboard?.writeText(`${window.location.origin}${window.location.pathname}`).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'));
const FAILED = new Set(['FAILED', 'TIMED_OUT', 'CANCELLED']);

/**
 * The job's actions: exactly one primary action for the state the run is in, and everything else behind one overflow menu.
 * The specialised tools (similar issues, sub-agent, watch, pin, template, subscriptions, export package) live in the menu's
 * tool sheet so the header never becomes a wall of equally weighted buttons.
 */
export function JobActions({ job, session, canWrite, controller, pendingApprovals = 0, onOpenSession, onOpenInbox, onOpenTab, onRefresh, tellOpen, onTellOpenChange, helpOpen, onHelpOpenChange }: {
    job: JobDetail;
    session: Session;
    canWrite: boolean;
    controller: TranscriptController;
    /** Pending access requests the person can act on; makes "Review request" the primary action. */
    pendingApprovals?: number;
    onOpenSession: () => void;
    onOpenInbox: () => void;
    onOpenTab: (tab: JobTab) => void;
    onRefresh: () => Promise<unknown> | void;
    tellOpen: boolean;
    onTellOpenChange: (open: boolean) => void;
    helpOpen: boolean;
    onHelpOpenChange: (open: boolean) => void;
}) {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { status } = useAuth();
    const finished = TERMINAL_STATES.includes(job.state);
    const waiting = job.state === 'WAITING_FOR_INPUT';
    const failed = FAILED.has(job.state);
    const hasChanges = session.changes.length > 0;
    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: orpc.agentJobs.get.queryKey({ input: { jobId: job.id } }) });
        void invalidateRouters(queryClient, 'agentJobs');
    };
    const cancel = useMutation(orpc.agentJobs.cancel.mutationOptions({ onSuccess: () => { toast.success('Cancelling…'); refresh(); }, onError: (error) => toast.error(error.message) }));
    // Only offered when the running worker can hold a run; a paused-or-not flag without that is just a note.
    const capabilities = useQuery({ ...orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }), staleTime: 60_000, retry: false });
    const canPause = capabilities.data?.pause !== false;
    const pause = useMutation(orpc.agentJobs.pause.mutationOptions({ onSuccess: () => { toast.success(job.state === 'QUEUED' ? 'Paused before it starts' : 'Pause requested — the agent stops between tool calls'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const resume = useMutation(orpc.agentJobs.resume.mutationOptions({ onSuccess: () => { toast.success('Resumed'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const priority = useMutation(orpc.agentJobs.setPriority.mutationOptions({ onSuccess: (_data, variables) => { toast.success(`Priority set to ${variables.priority}`); refresh(); }, onError: (error) => toast.error(error.message) }));
    const replay = useMutation(orpc.agentJobs.replay.mutationOptions({ onSuccess: ({ job: next, created }) => { toast.success(created ? 'Replay queued' : 'The same replay is already queued'); void navigate({ to: '/jobs/$jobId', params: { jobId: next.id } }); }, onError: (error) => toast.error(error.message) }));
    const investigate = useMutation(
        orpc.jobActions.investigateFailure.mutationOptions({
            onSuccess: ({ jobId, created }) => {
                toast.success(created ? 'Investigator started' : 'An investigator is already on this failure');
                void invalidateRouters(queryClient, 'agentJobs');
                void navigate({ to: '/jobs/$jobId', params: { jobId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const { explain, busy: explaining } = useExplainFailure(job, session);
    const [toolsOpen, setToolsOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [retryOpen, setRetryOpen] = useState(false);
    const [cancelOpen, setCancelOpen] = useState(false);
    const [handoffOpen, setHandoffOpen] = useState(false);
    const currentPriority = job.priority ?? 0;
    const markdown = () => sessionToMarkdown(job, session);
    const copy = (text: string, done: string) => void navigator.clipboard?.writeText(text).then(() => toast.success(done), () => toast.error('Could not copy to the clipboard'));
    const explainable = canExplainFailure(job);
    const fixable = canHandOff(job);
    useActionShortcuts({
        explain: explainable ? explain : undefined,
        handoff: fixable && canWrite ? () => setHandoffOpen(true) : undefined,
    });

    const primary = pendingApprovals ? (
        <Button size="sm" onClick={onOpenInbox}><InboxIcon />{canWrite ? `Review ${pendingApprovals === 1 ? 'the request' : `${pendingApprovals} requests`}` : 'See the request'}</Button>
    ) : waiting ? (
        <Button size="sm" onClick={onOpenSession}><MessageSquareTextIcon />{job.waitingFor === 'access' ? 'See the request' : 'Answer the agent'}</Button>
    ) : failed ? (
        <RetryDialog jobId={job.id} size="sm" variant="default" defaultFailed={job.failureMessage ?? ''}><RotateCcwIcon />Retry</RetryDialog>
    ) : !finished ? (
        <Button size="sm" variant="destructive" onClick={() => setCancelOpen(true)} disabled={!canWrite || cancel.isPending}><SquareIcon />Stop</Button>
    ) : job.pullRequestUrl ? (
        <Button asChild size="sm">
            <a href={job.pullRequestUrl} target="_blank" rel="noreferrer"><GitPullRequestIcon />Open pull request<ExternalLinkIcon /></a>
        </Button>
    ) : (
        <Button size="sm" variant="outline" onClick={() => onOpenTab(hasChanges ? 'changes' : 'details')}>
            {hasChanges ? 'View changes' : 'Read the result'}
        </Button>
    );

    return (
        <div className="flex items-center gap-2 max-lg:w-full">
            <div className="flex min-w-0 max-lg:flex-1">{primary}</div>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                    <Button size="icon-sm" variant="outline" aria-label="More actions" title="More actions"><EllipsisIcon /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                    {!finished ? <DropdownMenuItem onSelect={() => onTellOpenChange(true)}><MessageSquareTextIcon />Tell the agent…</DropdownMenuItem> : null}
                    <DropdownMenuItem onSelect={() => openAssistant({ prompt: jobQuestion(job) })}><SparklesIcon />Ask the assistant</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onOpenTab('compare')}><GitCompareArrowsIcon />Compare this run</DropdownMenuItem>
                    {job.issueUrl ? (
                        <DropdownMenuItem asChild>
                            <a href={job.issueUrl} target="_blank" rel="noreferrer"><TicketIcon />Open the ticket<ExternalLinkIcon className="ml-auto" /></a>
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    {explainable ? <DropdownMenuItem onSelect={explain} disabled={explaining}><SparklesIcon />Explain this failure</DropdownMenuItem> : null}
                    {job.state === 'FAILED' ? (
                        <DropdownMenuItem onSelect={() => investigate.mutate({ jobId: job.id })} disabled={!canWrite || investigate.isPending}><SearchIcon />Investigate this failure</DropdownMenuItem>
                    ) : null}
                    {fixable ? <DropdownMenuItem onSelect={() => setHandoffOpen(true)} disabled={!canWrite}><WrenchIcon />Hand off to a fixer…</DropdownMenuItem> : null}
                    {finished ? <DropdownMenuItem onSelect={() => setRetryOpen(true)} disabled={!canWrite}><RotateCcwIcon />Retry with feedback…</DropdownMenuItem> : null}
                    {!finished && canPause ? (
                        job.paused ? (
                            <DropdownMenuItem onSelect={() => resume.mutate({ jobId: job.id })} disabled={!canWrite || resume.isPending}><PlayIcon />Resume this job</DropdownMenuItem>
                        ) : (
                            <DropdownMenuItem onSelect={() => pause.mutate({ jobId: job.id })} disabled={!canWrite || pause.isPending}><PauseIcon />Pause between tool calls</DropdownMenuItem>
                        )
                    ) : null}
                    {finished ? <DropdownMenuItem onSelect={() => replay.mutate({ jobId: job.id })} disabled={!canWrite || replay.isPending}><HistoryIcon />Replay from the same task</DropdownMenuItem> : null}
                    {!finished ? <DropdownMenuItem onSelect={() => setCancelOpen(true)} disabled={!canWrite}><SquareIcon />Stop this job…</DropdownMenuItem> : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void copyLink()}><LinkIcon />Copy link</DropdownMenuItem>
                    {job.branchName ? <DropdownMenuItem onSelect={() => copy(job.branchName!, 'Branch name copied')}><GitBranchIcon />Copy branch name</DropdownMenuItem> : null}
                    {job.failureMessage || job.failureKind ? <DropdownMenuItem onSelect={() => copy(failureCopyText(job, `${window.location.origin}/jobs/${job.id}`), 'Failure copied')}><CopyIcon />Copy failure</DropdownMenuItem> : null}
                    <DropdownMenuItem onSelect={() => download(exportFileName(job), markdown(), 'text/markdown;charset=utf-8')}><DownloadIcon />Download as Markdown</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => download(exportJsonFileName(job), sessionToJson(job, session), 'application/json')}><FileJsonIcon />Download as JSON</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Scheduling priority</DropdownMenuLabel>
                    {[{ value: 10, label: 'High' }, { value: 0, label: 'Normal' }, { value: -10, label: 'Low' }].map((entry) => (
                        <DropdownMenuItem key={entry.value} onSelect={() => priority.mutate({ jobId: job.id, priority: entry.value })} disabled={!canWrite || priority.isPending || currentPriority === entry.value}>
                            <ListOrderedIcon />{entry.label}{currentPriority === entry.value ? ' (current)' : ''}
                        </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => controller.expandAll(true)}><ChevronsUpDownIcon />Expand all tool details</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => controller.expandAll(false)}><ChevronsDownUpIcon />Collapse all tool details</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void onRefresh()}><RefreshCwIcon />Refresh the page data</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onHelpOpenChange(true)}><KeyboardIcon />Keyboard shortcuts</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setToolsOpen(true)}><EllipsisIcon />More tools…</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            <Dialog open={toolsOpen} onOpenChange={setToolsOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>More actions</DialogTitle>
                        <DialogDescription>Secondary tools for this run. Nothing here changes the job by itself.</DialogDescription>
                    </DialogHeader>
                    <div className="flex flex-wrap items-center gap-2">
                        <SimilarAction job={job} />
                        <SpawnAction job={job} canWrite={canWrite} />
                        <WatchButton jobId={job.id} title={job.issueTitle ?? job.sourceRef} state={job.state} />
                        <PinJobButton job={job} user={status?.user?.login} size="sm" label />
                        <JobTemplateAction job={job} canWrite={canWrite} />
                        <JobSubscriptions job={job} />
                        <ExportBundle job={job} session={session} />
                        <CopyMarkdown getText={markdown} />
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog open={tellOpen} onOpenChange={onTellOpenChange}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Tell the agent something</DialogTitle>
                        <DialogDescription>The agent reads it when it next asks for context.</DialogDescription>
                    </DialogHeader>
                    <TellAgent jobId={job.id} canWrite={canWrite} bare onSent={() => onTellOpenChange(false)} />
                </DialogContent>
            </Dialog>

            <Dialog open={helpOpen} onOpenChange={onHelpOpenChange}>
                <DialogContent className="sm:max-w-sm">
                    <DialogHeader>
                        <DialogTitle>Keyboard shortcuts</DialogTitle>
                        <DialogDescription>They never fire while you are typing in a field.</DialogDescription>
                    </DialogHeader>
                    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-sm">
                        {SHORTCUTS.map((entry) => (
                            <div key={entry.keys} className="contents">
                                <dt><kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{entry.keys}</kbd></dt>
                                <dd className="text-muted-foreground">{entry.what}</dd>
                            </div>
                        ))}
                    </dl>
                </DialogContent>
            </Dialog>

            <RetryDialog jobId={job.id} size="sm" defaultFailed={job.failureMessage ?? ''} open={retryOpen} onOpenChange={setRetryOpen} trigger={false} />
            <HandoffDialog job={job} open={handoffOpen} onOpenChange={setHandoffOpen} />
            <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Stop this job?</DialogTitle>
                        <DialogDescription>The agent stops where it is. Work it did not publish is lost.</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setCancelOpen(false)}>Keep running</Button>
                        <Button variant="destructive" disabled={!canWrite || cancel.isPending} onClick={() => { cancel.mutate({ jobId: job.id }); setCancelOpen(false); }}>Stop the job</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
