import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { AlarmClockIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, toast } from '@/components/app/kit';
import type { JobDetail } from '@/components/session/use-job-session';
import { invalidateRouters, orpc } from '@/lib/api';
import { TERMINAL_STATES } from '@/lib/format';
import { backoffMs, cancelScheduledRetry, dueRetries, parseScheduleTime, plannedRetryAt, readRetrySchedules, retryAtForAttempt, scheduleFor, scheduleRetry, writeRetrySchedules, type RetrySchedule as RetryScheduleEntry } from '@/lib/job-retry';

const localInput = (iso: string): string => {
    const date = new Date(iso);
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * Retry scheduling on a finished job: send it now, at a chosen time, or after the scheduler's backoff. The schedule is
 * kept in this browser and sent when it comes due while this page is open; the server's own next attempt, when one is
 * recorded, is shown too and is never promised to be overridden.
 */
export function RetrySchedule({ job, canWrite }: { job: JobDetail; canWrite: boolean }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [entries, setEntries] = useState<RetryScheduleEntry[]>([]);
    const [open, setOpen] = useState(false);
    const [when, setWhen] = useState('');
    const [note, setNote] = useState('');
    const fired = useRef<string | null>(null);
    const now = Date.now();
    const finished = TERMINAL_STATES.includes(job.state);
    const scheduled = useMemo(() => scheduleFor(entries, job.id), [entries, job.id]);
    const planned = plannedRetryAt(job, now);

    useEffect(() => setEntries(readRetrySchedules()), [job.id]);
    useEffect(() => {
        if (!finished) return;
        const sync = () => setEntries(readRetrySchedules());
        const clock = window.setInterval(sync, 15_000);
        return () => window.clearInterval(clock);
    }, [finished]);

    const save = (list: RetryScheduleEntry[]) => {
        writeRetrySchedules(list);
        setEntries(list);
    };
    const retry = useMutation(
        orpc.agentJobs.retry.mutationOptions({
            onSuccess: ({ job: created }) => {
                toast.success('Retry queued');
                save(cancelScheduledRetry(readRetrySchedules(), job.id));
                fired.current = job.id;
                void invalidateRouters(queryClient, 'agentJobs');
                void navigate({ to: '/jobs/$jobId', params: { jobId: created.id } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    // A due schedule is sent once, from this tab, while the person keeps the job open.
    useEffect(() => {
        if (!finished || !canWrite || retry.isPending || fired.current === job.id) return;
        const due = dueRetries(readRetrySchedules(), Date.now()).find((entry) => entry.jobId === job.id);
        if (due) retry.mutate({ jobId: job.id, ...(due.note ? { note: due.note } : {}) });
    }, [entries, finished, canWrite, retry, job.id]);

    if (!finished) return null;
    // A successful run has nothing to retry unless a person explicitly scheduled one for it.
    if (job.state !== 'FAILED' && job.state !== 'TIMED_OUT' && !scheduled) return null;

    const add = (mode: 'time' | 'backoff') => {
        let atIso: string;
        if (mode === 'backoff') {
            atIso = retryAtForAttempt(Date.now(), job.attempts);
        } else {
            const parsed = parseScheduleTime(when);
            if ('error' in parsed) {
                toast.error(parsed.error);
                return;
            }
            atIso = parsed.at;
        }
        const entry: RetryScheduleEntry = { jobId: job.id, at: atIso, mode, attempt: job.attempts, note: note.trim(), createdAt: new Date().toISOString() };
        save(scheduleRetry(readRetrySchedules(), entry));
        setOpen(false);
        setNote('');
        toast.success(`Retry scheduled for ${new Date(atIso).toLocaleString()}`);
    };

    return (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 px-3 py-1.5 text-xs" role="group" aria-label="Retry scheduling">
            <AlarmClockIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
            {scheduled ? (
                <>
                    <span>Scheduled retry <strong className="font-medium">{new Date(scheduled.at).toLocaleString()}</strong>{scheduled.mode === 'backoff' ? ' (backoff)' : ''}</span>
                    <Button size="xs" variant="ghost" disabled={!canWrite || retry.isPending} onClick={() => save(cancelScheduledRetry(readRetrySchedules(), job.id))}><XIcon />Cancel schedule</Button>
                </>
            ) : (
                <span>Next attempt <strong className="font-medium">{new Date(planned.at).toLocaleString()}</strong> ({planned.source === 'server' ? 'from the scheduler' : `backoff after ${job.attempts} attempt${job.attempts === 1 ? '' : 's'}`})</span>
            )}
            {job.nextAttemptAt && Date.parse(job.nextAttemptAt) > now ? <span className="text-muted-foreground">· server: {new Date(job.nextAttemptAt).toLocaleString()}</span> : null}
            <div className="ml-auto flex gap-1">
                <Button size="xs" variant="outline" disabled={!canWrite || retry.isPending} onClick={() => setOpen(true)}><AlarmClockIcon />Schedule</Button>
                <Button size="xs" variant="outline" disabled={!canWrite || retry.isPending} onClick={() => retry.mutate({ jobId: job.id })}><RotateCcwIcon />Retry now</Button>
            </div>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Schedule a retry</DialogTitle>
                        <DialogDescription>The retry is sent from this tab when it becomes due; the server's own backoff stays authoritative.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-3">
                        <Field label="When" hint="Local time, within the next 90 days.">
                            <Input type="datetime-local" value={when} min={localInput(new Date(Date.now() + 60_000).toISOString())} onChange={(event) => setWhen(event.target.value)} aria-label="Retry time" />
                        </Field>
                        <div className="flex flex-wrap gap-2">
                            {[0, 1, 2].map((step) => (
                                <Button key={step} size="xs" variant="outline" onClick={() => setWhen(localInput(retryAtForAttempt(Date.now(), job.attempts + step)))}>
                                    in {Math.round(backoffMs(job.attempts + step) / 1000)}s
                                </Button>
                            ))}
                        </div>
                        <Field label="What to tell the retry" hint="Optional: what went wrong, a constraint, what to do differently.">
                            <Input value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} aria-label="Retry feedback" placeholder="For example: use the v2 payment API" />
                        </Field>
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                        <LoadingButton variant="outline" loading={false} onClick={() => add('backoff')}>Use backoff</LoadingButton>
                        <LoadingButton disabled={!when} onClick={() => add('time')}>Schedule</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
