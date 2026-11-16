import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { SparklesIcon, WrenchIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { openAssistant } from '@/lib/assistant';
import { failureExplanationPrompt, latestToolErrors, type JobActionJob } from '@/lib/job-actions';
import { fetchAutopsy } from '@/lib/job-observability';
import type { Session } from '@/lib/session';

/** Ask the assistant, with the job's evidence preloaded. No AI call happens here: the assistant panel answers. */
export function useExplainFailure(job: JobActionJob, session?: Pick<Session, 'items'>) {
    const [busy, setBusy] = useState(false);
    const explain = async () => {
        setBusy(true);
        // The autopsy is a nice-to-have: a failed observability call must not block the explanation.
        const autopsy = await fetchAutopsy(job.id).catch(() => null);
        setBusy(false);
        openAssistant({
            prompt: failureExplanationPrompt(job, {
                jobUrl: `${window.location.origin}/jobs/${job.id}`,
                toolErrors: latestToolErrors(session?.items ?? []),
                autopsy,
            }),
        });
    };
    return { explain: () => void explain(), busy };
}

export function ExplainFailureButton({ job, session, size = 'xs' }: { job: JobActionJob; session?: Pick<Session, 'items'>; size?: 'xs' | 'sm' }) {
    const { explain, busy } = useExplainFailure(job, session);
    return (
        <Button size={size} variant="outline" disabled={busy} onClick={explain}>
            <SparklesIcon />{busy ? 'Reading the failure…' : 'Explain this failure'}
        </Button>
    );
}

/** One fixer per source job: the server's idempotency key makes a second click return the same child. */
export function useHandoffJob() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    return useMutation(
        orpc.agentJobs.handoff.mutationOptions({
            onSuccess: ({ jobId, created }) => {
                toast.success(created ? 'Fixer job started' : 'A fixer is already on this');
                void invalidateRouters(queryClient, 'agentJobs');
                void navigate({ to: '/jobs/$jobId', params: { jobId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
}

/** The confirmation, controllable so the more menu and the command palette can open it without a visible trigger. */
export function HandoffDialog({ job, open, onOpenChange }: { job: JobActionJob; open: boolean; onOpenChange: (open: boolean) => void }) {
    const handoff = useHandoffJob();
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Hand this off to a fixer?</DialogTitle>
                    <DialogDescription>
                        A new task job starts on {job.repositoryFullName ?? 'the same repository'} with this job&apos;s summary and evidence, and an instruction to fix the issue and open a pull/merge request. The source job is left untouched.
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
                    <Button disabled={handoff.isPending} onClick={() => handoff.mutate({ jobId: job.id })}>{handoff.isPending ? 'Starting…' : 'Start the fixer'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function HandOffButton({ job, canWrite, size = 'xs' }: { job: JobActionJob; canWrite: boolean; size?: 'xs' | 'sm' }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button size={size} variant="outline" disabled={!canWrite} aria-label="Hand off to a fixer" onClick={() => setOpen(true)}>
                <WrenchIcon />Hand off to a fixer
            </Button>
            <HandoffDialog job={job} open={open} onOpenChange={setOpen} />
        </>
    );
}
