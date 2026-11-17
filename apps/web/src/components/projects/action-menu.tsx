import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClockIcon, ZapIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { toast } from '@/components/app/kit';
import { cn } from '@/lib/utils';
import { actionsApi } from './action-api';

interface Started {
    title: string;
    jobIds: string[];
    created: boolean | null;
    schedule?: { id: string; name: string; created: boolean };
    plan?: string[];
}

/** The registry of contextual actions for one project: one click runs one, and unavailable ones say why on hover. */
export function ProjectActions({ project, repository, label, text }: { project: string; repository: string; label: string; /** Render a labelled button instead of the icon, for an empty state or a page header. */ text?: string }) {
    const queryClient = useQueryClient();
    const [started, setStarted] = useState<Started | null>(null);
    const actions = useQuery({ ...actionsApi.list.queryOptions({ input: { project, repository } }), staleTime: 30_000 });

    const done = (result: Started) => {
        setStarted(result);
        if (result.jobIds.length) toast.success(`${result.title}: job started`);
        void queryClient.invalidateQueries({ queryKey: actionsApi.health.queryKey({ input: { project } }) });
    };

    const run = useMutation(
        actionsApi.run.mutationOptions({
            onSuccess: (result) => {
                const found = actions.data?.actions.find((action) => action.id === result.action);
                done({
                    title: found?.label ?? result.action,
                    jobIds: result.jobIds,
                    created: result.created,
                    ...(result.plan?.length ? { plan: result.plan } : {}),
                    ...(result.schedule ? { schedule: { id: result.schedule.id, name: result.schedule.name, created: Boolean(result.created) } } : {}),
                });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const monthly = useMutation(
        actionsApi.monthlySchedule.mutationOptions({
            onSuccess: (result) => done({ title: 'Monthly learning schedule', jobIds: [], created: result.created, schedule: { id: result.schedule.id, name: result.schedule.name, created: result.created } }),
            onError: (error) => toast.error(error.message),
        }),
    );

    const busy = run.isPending || monthly.isPending;

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button size={text ? 'sm' : 'icon-sm'} variant={text ? 'outline' : 'ghost'} aria-label={`Actions for ${label}`} title="Run an action for this project">
                        <ZapIcon />{text ?? null}
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80">
                    <DropdownMenuLabel className="flex items-center justify-between">
                        Actions
                        {actions.isFetching ? <span className="text-xs font-normal text-muted-foreground">Loading…</span> : null}
                    </DropdownMenuLabel>
                    {actions.isError ? <DropdownMenuItem disabled title={actions.error.message}>Could not load actions</DropdownMenuItem> : null}
                    {(actions.data?.actions ?? []).map((action) => {
                        const available = action.availability === 'available';
                        return (
                            <DropdownMenuItem
                                key={action.id}
                                aria-disabled={!available || busy}
                                className={cn('items-start', (!available || busy) && 'opacity-50')}
                                title={available ? action.description : (action.why ?? action.description)}
                                onSelect={(event) => {
                                    if (!available) {
                                        event.preventDefault();
                                        toast.info(action.label, { description: action.why ?? 'Not available right now' });
                                        return;
                                    }
                                    if (busy) return;
                                    run.mutate({ action: action.id, project, repository });
                                }}
                            >
                                <div className="grid gap-0.5">
                                    <div className="flex items-center gap-2">
                                        <span className="font-medium">{action.label}</span>
                                        {action.requiresApproval ? <Badge variant="outline" className="text-[10px]">approval</Badge> : null}
                                    </div>
                                    <span className="text-xs text-muted-foreground">{available ? action.description : (action.why ?? 'Not available right now')}</span>
                                </div>
                            </DropdownMenuItem>
                        );
                    })}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        disabled={!repository || monthly.isPending}
                        title={repository ? 'Create a paused monthly onboarding schedule for this repository' : 'This project has no code repository'}
                        onSelect={(event) => {
                            if (!repository) {
                                event.preventDefault();
                                toast.info('Monthly learning schedule', { description: 'This project has no code repository to learn' });
                                return;
                            }
                            monthly.mutate({ project, repository });
                        }}
                    >
                        <CalendarClockIcon />
                        <div className="grid gap-0.5">
                            <span className="font-medium">Monthly learning schedule</span>
                            <span className="text-xs text-muted-foreground">Re-runs onboarding once a month, paused until you turn it on</span>
                        </div>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            <Dialog open={Boolean(started)} onOpenChange={(open) => { if (!open) setStarted(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{started?.title ?? 'Action'}</DialogTitle>
                        <DialogDescription>{started?.schedule ? (started.schedule.created ? 'The schedule was created, paused.' : 'This repository already has its monthly schedule.') : 'The work is queued as an ordinary agent job.'}</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-2 text-sm">
                        {started?.schedule ? (
                            <Link to="/schedules" className="underline" onClick={() => setStarted(null)}>
                                {started.schedule.name}
                            </Link>
                        ) : null}
                        {(started?.jobIds ?? []).map((jobId) => (
                            <Link key={jobId} to="/jobs/$jobId" params={{ jobId }} className="underline" onClick={() => setStarted(null)}>
                                Job {jobId.slice(0, 8)}
                            </Link>
                        ))}
                        {started?.plan?.length ? (
                            <ol className="ml-4 list-decimal text-muted-foreground">
                                {started.plan.map((step) => <li key={step}>{step}</li>)}
                            </ol>
                        ) : null}
                        {started && !started.jobIds.length && !started.schedule ? <span className="text-muted-foreground">Nothing was started.</span> : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setStarted(null)}>Close</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
