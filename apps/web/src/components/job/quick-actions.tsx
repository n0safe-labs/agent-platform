import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DownloadIcon, ExternalLinkIcon, EllipsisIcon, FileJsonIcon, HistoryIcon, KeyboardIcon, LinkIcon, MessageSquareTextIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, ListOrderedIcon, PauseIcon, PlayIcon, RotateCcwIcon, SparklesIcon, SquareIcon, TicketIcon, GitPullRequestIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { ConfirmDialog, toast } from '@/components/app/kit';
import { CopyMarkdown } from '@/components/session/copy-markdown';
import { RetryDialog } from '@/components/session/retry-dialog';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { TellAgent } from '@/components/tell-agent';
import { invalidateRouters, orpc } from '@/lib/api';
import { jobQuestion, openAssistant } from '@/lib/assistant';
import { TERMINAL_STATES } from '@/lib/format';
import type { Session } from '@/lib/session';
import { exportFileName, exportJsonFileName, sessionToJson, sessionToMarkdown } from '@/lib/session-export';
import { SimilarAction } from './similar-action';
import { SpawnAction } from './spawn-action';
import { ActionButton, Tip } from './tip';
import { WatchButton } from './watch-button';
import { SHORTCUTS } from './use-shortcuts';

function download(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const copyLink = () => navigator.clipboard?.writeText(`${window.location.origin}${window.location.pathname}`).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'));

/**
 * The job's quick actions, in one toolbar: say something to the agent, look for duplicates, delegate, retry or cancel, jump to the
 * pull request or ticket, take the session away. Labels from the `xl` breakpoint; every button has a name and a tooltip.
 */
export function QuickActions({ job, session, canWrite, controller, tellOpen, onTellOpenChange, helpOpen, onHelpOpenChange }: {
    job: JobDetail;
    session: Session;
    canWrite: boolean;
    controller: TranscriptController;
    tellOpen: boolean;
    onTellOpenChange: (open: boolean) => void;
    helpOpen: boolean;
    onHelpOpenChange: (open: boolean) => void;
}) {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const finished = TERMINAL_STATES.includes(job.state);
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
    const [menuOpen, setMenuOpen] = useState(false);
    const currentPriority = job.priority ?? 0;
    const markdown = () => sessionToMarkdown(job, session);

    return (
        <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Quick actions">
            {!finished ? (
                <Popover open={tellOpen} onOpenChange={onTellOpenChange}>
                    <Tip label="Tell this agent something">
                        <PopoverTrigger asChild>
                            <ActionButton icon={<MessageSquareTextIcon />} label="Tell the agent" />
                        </PopoverTrigger>
                    </Tip>
                    <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))]">
                        <TellAgent jobId={job.id} canWrite={canWrite} bare onSent={() => onTellOpenChange(false)} />
                    </PopoverContent>
                </Popover>
            ) : null}
            <SimilarAction job={job} />
            <SpawnAction job={job} canWrite={canWrite} />
            {!finished ? <WatchButton jobId={job.id} title={job.issueTitle ?? job.sourceRef} state={job.state} /> : null}
            <Tip label="Ask the assistant about this run, beside the session">
                <Button size="sm" variant="outline" className="shrink-0" aria-label="Ask the assistant about this job" onClick={() => openAssistant({ prompt: jobQuestion(job) })}>
                    <SparklesIcon /><span className="hidden xl:inline">Ask assistant</span>
                </Button>
            </Tip>

            <span className="mx-0.5 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />

            {finished ? (
                <Tip label="Run this job again, with feedback if you like">
                    <span className="inline-flex">
                        <RetryDialog jobId={job.id} size="sm" defaultFailed={job.failureMessage ?? ''}><RotateCcwIcon /><span className="hidden xl:inline">Retry</span><span className="sr-only xl:hidden">Retry</span></RetryDialog>
                    </span>
                </Tip>
            ) : (
                <ConfirmDialog title="Cancel this job?" description="The agent stops where it is. Work it did not publish is lost." confirmLabel="Cancel the job" destructive onConfirm={() => cancel.mutate({ jobId: job.id })}>
                    <ActionButton icon={<SquareIcon />} label="Cancel" variant="outline" className="text-destructive hover:text-destructive" disabled={!canWrite || cancel.isPending} />
                </ConfirmDialog>
            )}
            {job.pullRequestUrl ? (
                <Tip label="Open the pull/merge request">
                    <Button asChild size="sm" variant="default" className="shrink-0">
                        <a href={job.pullRequestUrl} target="_blank" rel="noreferrer" aria-label="Open pull request"><GitPullRequestIcon /><span className="hidden xl:inline">Open pull request</span><ExternalLinkIcon className="hidden xl:block" /></a>
                    </Button>
                </Tip>
            ) : null}
            {job.issueUrl ? (
                <Tip label={`Open ${job.sourceRef} on ${job.sourcePlugin}`}>
                    <Button asChild size="sm" variant="outline" className="shrink-0">
                        <a href={job.issueUrl} target="_blank" rel="noreferrer" aria-label="Open ticket"><TicketIcon /><span className="hidden xl:inline">Open ticket</span><ExternalLinkIcon className="hidden xl:block" /></a>
                    </Button>
                </Tip>
            ) : null}

            <span className="mx-0.5 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />

            <CopyMarkdown getText={markdown} />
            <Tip label="Copy a link to this page">
                <Button size="icon-sm" variant="outline" aria-label="Copy the link to this job" onClick={() => void copyLink()}><LinkIcon /></Button>
            </Tip>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <Tip label="More">
                    <DropdownMenuTrigger asChild>
                        <Button size="icon-sm" variant="outline" aria-label="More actions"><EllipsisIcon /></Button>
                    </DropdownMenuTrigger>
                </Tip>
                <DropdownMenuContent align="end" className="w-60">
                    <DropdownMenuItem onSelect={() => download(exportFileName(job), markdown(), 'text/markdown;charset=utf-8')}><DownloadIcon />Download as Markdown</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => download(exportJsonFileName(job), sessionToJson(job, session), 'application/json')}><FileJsonIcon />Download as JSON</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void copyLink()}><LinkIcon />Share link</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => controller.expandAll(true)}><ChevronsUpDownIcon />Expand all tool details</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => controller.expandAll(false)}><ChevronsDownUpIcon />Collapse all tool details</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {!finished && canPause ? (
                        job.paused ? (
                            <DropdownMenuItem onSelect={() => resume.mutate({ jobId: job.id })} disabled={!canWrite || resume.isPending}><PlayIcon />Resume this job</DropdownMenuItem>
                        ) : (
                            <DropdownMenuItem onSelect={() => pause.mutate({ jobId: job.id })} disabled={!canWrite || pause.isPending}><PauseIcon />Pause between tool calls</DropdownMenuItem>
                        )
                    ) : finished ? (
                        <DropdownMenuItem onSelect={() => replay.mutate({ jobId: job.id })} disabled={!canWrite || replay.isPending}><HistoryIcon />Replay from the same task</DropdownMenuItem>
                    ) : null}
                    <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Scheduling priority</DropdownMenuLabel>
                    {[{ value: 10, label: 'High' }, { value: 0, label: 'Normal' }, { value: -10, label: 'Low' }].map((entry) => (
                        <DropdownMenuItem key={entry.value} onSelect={() => priority.mutate({ jobId: job.id, priority: entry.value })} disabled={!canWrite || priority.isPending || currentPriority === entry.value}>
                            <ListOrderedIcon />{entry.label}{currentPriority === entry.value ? ' (current)' : ''}
                        </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onHelpOpenChange(true)}><KeyboardIcon />Keyboard shortcuts</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <Popover open={helpOpen} onOpenChange={onHelpOpenChange}>
                <Tip label="Keyboard shortcuts ( ? )">
                    <PopoverTrigger asChild>
                        <Button size="icon-sm" variant="ghost" aria-label="Keyboard shortcuts"><KeyboardIcon /></Button>
                    </PopoverTrigger>
                </Tip>
                <PopoverContent align="end" className="w-64">
                    <p className="text-sm font-medium">Keyboard shortcuts</p>
                    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-sm">
                        {SHORTCUTS.map((entry) => (
                            <div key={entry.keys} className="contents">
                                <dt><kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{entry.keys}</kbd></dt>
                                <dd className="text-muted-foreground">{entry.what}</dd>
                            </div>
                        ))}
                    </dl>
                </PopoverContent>
            </Popover>
        </div>
    );
}
