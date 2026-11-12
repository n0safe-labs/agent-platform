import { useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { LoadingButton, SwitchField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/**
 * Retry a finished job, optionally with feedback ("use the other API: the first attempt did X") and for this run only as
 * fully autonomous. The feedback becomes part of what the new run is told; the new run opens straight away.
 */
export function RetryDialog({ jobId, children, size = 'default' }: { jobId: string; children?: ReactNode; size?: 'default' | 'sm' }) {
    const { canWrite } = useAuth();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    const [note, setNote] = useState('');
    const [autonomous, setAutonomous] = useState(false);
    const retry = useMutation(
        orpc.agentJobs.retry.mutationOptions({
            onSuccess: ({ job }) => {
                toast.success('Retry queued');
                setOpen(false);
                setNote('');
                setAutonomous(false);
                void invalidateRouters(queryClient, 'agentJobs');
                void navigate({ to: '/jobs/$jobId', params: { jobId: job.id } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button variant="outline" size={size} disabled={!canWrite}>{children ?? 'Retry'}</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Retry this job</DialogTitle>
                    <DialogDescription>A new run starts from the same ticket. Tell it what went wrong, or what to do differently, and it will act on that.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    <Textarea aria-label="Feedback for the next run" rows={5} maxLength={4000} value={note} placeholder="Optional: for example, “Use the v2 payment API; the first attempt changed the old one.”" onChange={(event) => setNote(event.target.value)} />
                    <SwitchField checked={autonomous} onChange={setAutonomous} label="Run fully autonomous this time" hint="For this run only: it decides alone and never waits for an answer or an approval, whatever the project says." />
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                    <LoadingButton loading={retry.isPending} onClick={() => retry.mutate({ jobId, ...(note.trim() ? { note: note.trim() } : {}), ...(autonomous ? { autonomy: 'autonomous' as const } : {}) })}>Retry</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
