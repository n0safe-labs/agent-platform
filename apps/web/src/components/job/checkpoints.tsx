import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FileDiffIcon, ListTreeIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { EmptyState, Notice, toast } from '@/components/app/kit';
import { RelTime } from '@/components/session/rel-time';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { TERMINAL_STATES } from '@/lib/format';
import { transcriptCheckpoints, type CockpitTone } from '@/lib/job-cockpit';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

const TONE: Record<CockpitTone, string> = {
    ok: 'bg-success',
    err: 'bg-destructive',
    warn: 'bg-warning',
    info: 'bg-info',
    plain: 'bg-muted-foreground/60',
};

/** The steps worth jumping between: each turn, tool call, phase change, question and card. */
export function CheckpointPanel({ session, controller }: { session: Pick<Session, 'items' | 'turns'>; controller: TranscriptController }) {
    const checkpoints = useMemo(() => transcriptCheckpoints(session), [session]);
    if (!checkpoints.length) {
        return <EmptyState icon={<ListTreeIcon />} title="No steps yet">The agent's turns, calls and phase changes become a scrubber here.</EmptyState>;
    }
    return (
        <section className="grid gap-2" aria-label="Session steps">
            <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Steps</h3>
                <span className="text-[11px] tabular-nums text-muted-foreground">{checkpoints.length}</span>
            </div>
            <ol className="grid gap-0.5">
                {checkpoints.map((checkpoint) => (
                    <li key={checkpoint.id}>
                        <button
                            type="button"
                            className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => controller.jumpTo(checkpoint.domId)}
                            aria-label={`Jump to ${checkpoint.label}`}
                        >
                            <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', TONE[checkpoint.tone])} aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium">{checkpoint.label}</span>
                                {checkpoint.detail ? <span className="block truncate text-xs text-muted-foreground">{checkpoint.detail}</span> : null}
                            </span>
                            <RelTime iso={checkpoint.at} className="shrink-0 text-[10px] text-muted-foreground" />
                        </button>
                    </li>
                ))}
            </ol>
        </section>
    );
}

// ---------------------------------------------------------------- stored checkpoints

/** Snapshots the worker reported for this job. One query, shared by the list and the header. */
export function useStoredCheckpoints(jobId: string, live: boolean) {
    const { isMember } = useAuth();
    return useQuery({
        ...orpc.agentJobs.checkpoints.queryOptions({ input: { jobId } }),
        enabled: isMember,
        refetchInterval: live ? 15_000 : false,
    });
}

/** The last place this run got to, for the header: its step and what the agent was doing. */
export function LastCheckpoint({ jobId, live }: { jobId: string; live: boolean }) {
    const { data } = useStoredCheckpoints(jobId, live);
    const last = data?.checkpoints.at(-1);
    if (!last) return null;
    return (
        <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap" title={last.summary ?? 'The last place this run got to'}>
            <span className="text-muted-foreground [&_svg]:size-3.5" aria-hidden="true"><ListTreeIcon /></span>
            checkpoint <strong className="font-medium text-foreground">step {last.step}</strong>
            {last.summary ? <span className="max-w-48 truncate text-muted-foreground">{last.summary}</span> : null}
        </span>
    );
}

/**
 * Where the run got to, with the option to continue from there. A checkpoint is a conversation, never a filesystem: the
 * new run is seeded from the base revision again, so files changed after the snapshot are not restored.
 */
export function StoredCheckpoints({ job }: { job: JobDetail }) {
    const navigate = useNavigate();
    const { isMember, canWrite } = useAuth();
    const live = !TERMINAL_STATES.includes(job.state);
    const query = useStoredCheckpoints(job.id, live);
    const capabilities = useQuery({ ...orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }), enabled: isMember, staleTime: 60_000, retry: false });
    const resume = useMutation(
        orpc.agentJobs.retry.mutationOptions({
            onSuccess: ({ job: next }) => {
                toast.success('Continuing from the checkpoint in a new run');
                void navigate({ to: '/jobs/$jobId', params: { jobId: next.id } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const checkpoints = query.data?.checkpoints ?? [];
    const resumable = canWrite && TERMINAL_STATES.includes(job.state) && capabilities.data?.checkpoints !== false;
    return (
        <section className="grid gap-2" aria-label="Stored checkpoints">
            <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Checkpoints</h3>
                {checkpoints.length ? <span className="text-[11px] tabular-nums text-muted-foreground">{checkpoints.length}</span> : null}
            </div>
            {query.isLoading ? <p className="text-sm text-muted-foreground">Loading checkpoints…</p> : query.isError ? (
                <Notice tone="err" title="Could not load checkpoints">{query.error.message}</Notice>
            ) : !checkpoints.length ? (
                <EmptyState icon={<ListTreeIcon />} title="No checkpoints yet">A checkpoint is written after each step of a run that reports them; the list fills as the agent works.</EmptyState>
            ) : (
                <ol className="grid gap-1">
                    {checkpoints.map((checkpoint) => (
                        <li key={checkpoint.id} className="grid gap-1 rounded-md border bg-card px-2 py-1.5 text-sm">
                            <div className="flex items-start gap-2">
                                <Badge variant="outline" className="shrink-0 font-mono text-[11px]">step {checkpoint.step}</Badge>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-xs">{checkpoint.summary ?? 'No summary reported'}</span>
                                    <RelTime iso={checkpoint.createdAt} className="text-[10px] text-muted-foreground" />
                                </span>
                                {resumable ? (
                                    <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        disabled={resume.isPending}
                                        onClick={() => resume.mutate({ jobId: job.id, resumeFromCheckpoint: { checkpointId: checkpoint.id } })}
                                        aria-label={`Resume from checkpoint ${checkpoint.step}`}
                                    >
                                        Resume from here
                                    </Button>
                                ) : null}
                            </div>
                            {checkpoint.changedFiles?.length ? (
                                <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                                    <FileDiffIcon className="size-3" aria-hidden="true" />
                                    {checkpoint.changedFiles.slice(0, 6).map((file) => <code key={file} className="max-w-40 truncate rounded bg-muted px-1 py-0.5">{file}</code>)}
                                    {checkpoint.changedFiles.length > 6 ? <span>+{checkpoint.changedFiles.length - 6}</span> : null}
                                </div>
                            ) : null}
                            {resume.isError && resume.variables?.resumeFromCheckpoint?.checkpointId === checkpoint.id ? (
                                <p className="text-[11px] text-destructive">{resume.error.message}</p>
                            ) : null}
                        </li>
                    ))}
                </ol>
            )}
            {resumable && checkpoints.length ? (
                <p className="text-[11px] text-muted-foreground">Continuing keeps the conversation; the repository is checked out again, so edits made after the checkpoint are not restored.</p>
            ) : null}
        </section>
    );
}
