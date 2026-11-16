import { useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, SwitchField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { composeRetryFeedback } from '@/lib/hitl';

/**
 * Retry a finished job with structured feedback (what failed, a constraint, what to do differently) and for this
 * run only as fully autonomous. The feedback becomes part of what the new run is told; the new run opens straight away.
 */
export function RetryDialog({ jobId, children, size = 'default', defaultNote = '', defaultFailed = '', defaultConstraint = '', variant = 'outline', className, open: openProp, onOpenChange, trigger = true }: { jobId: string; children?: ReactNode; size?: 'default' | 'sm' | 'xs'; /** Starts the "do differently" box (a suggestion the person can edit). */ defaultNote?: string; /** Starts the "what failed" box, usually the run's failure message. */ defaultFailed?: string; defaultConstraint?: string; variant?: 'outline' | 'default' | 'secondary'; className?: string; /** Controlled open, for a menu or palette entry that already has its own trigger. */ open?: boolean; onOpenChange?: (open: boolean) => void; /** False hides the built-in trigger. */ trigger?: boolean }) {
    const { canWrite } = useAuth();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const [innerOpen, setInnerOpen] = useState(false);
    const open = openProp ?? innerOpen;
    const setOpen = onOpenChange ?? setInnerOpen;
    const [failed, setFailed] = useState(defaultFailed);
    const [constraint, setConstraint] = useState(defaultConstraint);
    const [differently, setDifferently] = useState(defaultNote);
    const [autonomous, setAutonomous] = useState(false);
    const reset = () => {
        setFailed(defaultFailed);
        setConstraint(defaultConstraint);
        setDifferently(defaultNote);
        setAutonomous(false);
    };
    const retry = useMutation(
        orpc.agentJobs.retry.mutationOptions({
            onSuccess: ({ job }) => {
                toast.success('Retry queued');
                setOpen(false);
                reset();
                void invalidateRouters(queryClient, 'agentJobs');
                void navigate({ to: '/jobs/$jobId', params: { jobId: job.id } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const note = composeRetryFeedback({ failed, constraint, differently });
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            {trigger ? (
                <DialogTrigger asChild>
                    <Button variant={variant} size={size} className={className} disabled={!canWrite}>{children ?? 'Retry'}</Button>
                </DialogTrigger>
            ) : null}
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Retry this job</DialogTitle>
                    <DialogDescription>Continues the same job from its last checkpoint, keeping the transcript and branch. Tell it what went wrong, any constraint, and what to do differently. To start a fresh job from the task, use “Replay from the same task”.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    <Field label="What failed" hint="The error, the wrong result, or the step that got stuck.">
                        <Textarea aria-label="What failed" rows={2} maxLength={1200} value={failed} placeholder="For example: the test suite timed out after the migration ran." onChange={(event) => setFailed(event.target.value)} />
                    </Field>
                    <Field label="Constraint" hint="Something the next run must respect.">
                        <Textarea aria-label="Constraint" rows={2} maxLength={800} value={constraint} placeholder="For example: do not change the legacy payment client." onChange={(event) => setConstraint(event.target.value)} />
                    </Field>
                    <Field label="Do differently" hint="The change that should make the next attempt succeed.">
                        <Textarea aria-label="Do differently" rows={3} maxLength={1800} value={differently} placeholder="For example: use the v2 payment API and add a test for the timeout path." onChange={(event) => setDifferently(event.target.value)} />
                    </Field>
                    <SwitchField checked={autonomous} onChange={setAutonomous} label="Run fully autonomous this time" hint="For this run only: it decides alone and never waits for an answer or an approval, whatever the project says." />
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                    <LoadingButton loading={retry.isPending} onClick={() => retry.mutate({ jobId, ...(note ? { note } : {}), ...(autonomous ? { autonomy: 'autonomous' as const } : {}) })}>Continue</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
