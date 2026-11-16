import { useEffect, useState } from 'react';
import { BellIcon, BellOffIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { toast } from '@/components/app/kit';
import type { JobDetail } from '@/components/session/use-job-session';
import { readSubscriptions, subscribe, subscriptionFor, SUBSCRIPTION_EVENT, toggleTrigger, unsubscribe, writeSubscriptions, type JobSubscription, type SubscriptionTrigger } from '@/lib/job-subscriptions';
import { TERMINAL_STATES } from '@/lib/format';
import { cn } from '@/lib/utils';

const TRIGGERS: Array<{ id: SubscriptionTrigger; label: string; hint: string }> = [
    { id: 'failure', label: 'Fails', hint: 'A failed run, including a timeout.' },
    { id: 'finish', label: 'Finishes', hint: 'Succeeds, fails, or is cancelled.' },
];

/**
 * Follow this job in the header: choose whether a failure, a finish, or both should reach the browser notification /
 * toast. The watcher mounted by the app compares the stored snapshot with live states.
 */
export function JobSubscriptions({ job }: { job: JobDetail }) {
    const [list, setList] = useState<JobSubscription[]>([]);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        const sync = () => setList(readSubscriptions());
        sync();
        window.addEventListener(SUBSCRIPTION_EVENT, sync);
        return () => window.removeEventListener(SUBSCRIPTION_EVENT, sync);
    }, []);
    const current = subscriptionFor(list, job.id);
    const title = job.issueTitle ?? job.sourceRef;
    const finished = TERMINAL_STATES.includes(job.state);

    const commit = (next: JobSubscription[], message: string) => {
        writeSubscriptions(next);
        setList(next);
        window.dispatchEvent(new Event(SUBSCRIPTION_EVENT));
        toast.success(message);
    };
    const follow = () => {
        const next = subscribe(list, { jobId: job.id, title, state: job.state });
        commit(next, finished ? 'Following: this job has already finished' : 'Following this job');
    };
    const stop = () => {
        setOpen(false);
        commit(unsubscribe(list, job.id), 'No longer following this job');
    };
    const flip = (trigger: SubscriptionTrigger) => {
        if (!current) return;
        const next = toggleTrigger(list, job.id, trigger);
        const entry = subscriptionFor(next, job.id);
        if (!entry?.triggers.length) {
            commit(unsubscribe(next, job.id), 'No trigger left: stopped following');
            setOpen(false);
            return;
        }
        commit(next, 'Notification choice saved');
    };

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button size="icon-sm" variant={current ? 'secondary' : 'outline'} aria-pressed={Boolean(current)} aria-label={current ? 'Manage job notifications' : 'Follow this job for notifications'} title={current ? 'Following this job' : 'Notify me when this job fails or finishes'}>
                    {current ? <BellIcon /> : <BellOffIcon />}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72">
                <div className="grid gap-2">
                    <div>
                        <p className="text-sm font-medium">Job notifications</p>
                        <p className="text-xs text-muted-foreground">Tell me when this job fails or finishes.</p>
                    </div>
                    {finished ? <p className="text-xs text-warning">This job has already finished; a new notification needs a new run.</p> : null}
                    {current ? (
                        <>
                            <div className="grid gap-1" role="group" aria-label="Notification triggers">
                                {TRIGGERS.map((trigger) => {
                                    const on = current.triggers.includes(trigger.id);
                                    return (
                                        <button key={trigger.id} type="button" aria-pressed={on} title={trigger.hint} className={cn('flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs', on ? 'border-info/40 bg-info/10 text-foreground' : 'text-muted-foreground hover:bg-muted')} onClick={() => flip(trigger.id)}>
                                            <span>{trigger.label}</span>
                                            <span className={cn('size-2 rounded-full', on ? 'bg-info' : 'bg-muted-foreground/30')} aria-hidden="true" />
                                        </button>
                                    );
                                })}
                            </div>
                            <Button size="sm" variant="ghost" onClick={stop}><BellOffIcon />Stop following</Button>
                        </>
                    ) : (
                        <Button size="sm" disabled={finished} onClick={follow}><BellIcon />Follow for failures and finishes</Button>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
}
