import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BanIcon, CircleStopIcon, PauseIcon, PowerIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Label } from '@n0safe-labs/ui/components/shadcn/label';
import { ConfirmDialog, ListSkeleton, Notice, StatusBadge, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';
import { useLocalDocument } from './use-local-document';

const ACTIVE_STATES = ['QUEUED', 'SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING', 'CLEANING_UP'];

const CHECKLIST = [
    { id: 'scopes', label: 'Know which projects and scopes the agent can touch right now.' },
    { id: 'schedules', label: 'Stop schedules before pausing jobs, or new work appears a minute later.' },
    { id: 'running', label: 'Pause running jobs: they are asked to stop safely, not killed mid-write.' },
    { id: 'queued', label: 'Cancel queued jobs that should never start.' },
    { id: 'access', label: 'Revoke repository access and pending capability grants that are no longer wanted.' },
    { id: 'evidence', label: 'Export the job transcript and the audit findings before cleaning up.' },
];

const CHECKLIST_KEY = 'kill-checklist';

export function KillSwitchPanel() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const ready = mounted && isMember;
    const [checked, setChecked, checklistReady] = useLocalDocument<string[]>(CHECKLIST_KEY, []);

    const jobs = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 50 } }), enabled: ready, refetchInterval: 30_000 });
    const schedules = useQuery({ ...orpc.schedules.list.queryOptions({ input: {} }), enabled: ready, refetchInterval: 60_000 });
    const refresh = () => void invalidateRouters(queryClient, 'agentJobs', 'schedules');

    const active = (jobs.data?.jobs ?? []).filter((job) => ACTIVE_STATES.includes(job.state));
    const enabledSchedules = (schedules.data?.schedules ?? []).filter((schedule) => schedule.enabled);

    const pauseJob = useMutation(orpc.agentJobs.pause.mutationOptions({
        onSuccess: () => { toast.success('Pause requested'); refresh(); },
        onError: (error) => toast.error(error.message),
    }));
    const cancelJob = useMutation(orpc.agentJobs.cancel.mutationOptions({
        onSuccess: () => { toast.success('Cancelling…'); refresh(); },
        onError: (error) => toast.error(error.message),
    }));
    const pauseAll = useMutation({
        mutationFn: async () => Promise.allSettled(active.map((job) => orpc.agentJobs.pause.call({ jobId: job.id }))),
        onSuccess: (results) => {
            const failed = results.filter((result) => result.status === 'rejected').length;
            if (failed) toast.warning(`Paused ${results.length - failed} of ${results.length}; ${failed} failed`);
            else toast.success(`Pause requested for ${results.length} active jobs`);
            refresh();
        },
        onError: (error) => toast.error(error.message),
    });
    const disableSchedules = useMutation({
        mutationFn: async () => Promise.allSettled(enabledSchedules.map((schedule) => orpc.schedules.update.call({ id: schedule.id, enabled: false }))),
        onSuccess: (results) => {
            const failed = results.filter((result) => result.status === 'rejected').length;
            if (failed) toast.warning(`Disabled ${results.length - failed} of ${results.length} schedules; ${failed} failed`);
            else toast.success(`Disabled ${results.length} schedules`);
            refresh();
        },
        onError: (error) => toast.error(error.message),
    });

    const toggle = (id: string) => {
        setChecked(checked.includes(id) ? checked.filter((entry) => entry !== id) : [...checked, id]);
    };

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><PowerIcon className="size-4" /> Kill switch</CardTitle>
                    <CardDescription>
                        There is no platform-wide stop endpoint. This page uses the actions that do exist: pause or cancel one job, pause every
                        active job on this page, and disable schedules so nothing new is queued.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4">
                    <Notice tone="warn" title="Pausing is safe, cancelling is not">
                        A paused running agent is told to stop at a safe point; work it had not published is kept for inspection. A cancelled job stops
                        where it is and its unpublished work is lost. Queued jobs can be paused before they ever start.
                    </Notice>
                    <div className="grid gap-3 sm:grid-cols-3">
                        <div className="rounded-lg border p-3">
                            <p className="text-xs uppercase tracking-wide text-muted-foreground">Active jobs</p>
                            <p className="text-2xl font-semibold tabular-nums">{active.length}</p>
                        </div>
                        <div className="rounded-lg border p-3">
                            <p className="text-xs uppercase tracking-wide text-muted-foreground">Enabled schedules</p>
                            <p className="text-2xl font-semibold tabular-nums">{enabledSchedules.length}</p>
                        </div>
                        <div className="rounded-lg border p-3">
                            <p className="text-xs uppercase tracking-wide text-muted-foreground">Checklist</p>
                            <p className="text-2xl font-semibold tabular-nums">{checked.length} / {CHECKLIST.length}</p>
                        </div>
                    </div>

                    <div className="grid gap-3">
                        <p className="text-sm font-medium">Before you stop anything</p>
                        {CHECKLIST.map((item) => (
                            <Label key={item.id} className="flex items-start gap-2 font-normal">
                                <Checkbox checked={checked.includes(item.id)} onCheckedChange={() => toggle(item.id)} disabled={!checklistReady} className="mt-0.5" />
                                <span className={checked.includes(item.id) ? 'text-muted-foreground line-through' : ''}>{item.label}</span>
                            </Label>
                        ))}
                        <p className="text-xs text-muted-foreground" aria-live="polite">{checked.length === CHECKLIST.length ? 'Checklist complete.' : `${CHECKLIST.length - checked.length} step(s) left.`}</p>
                    </div>

                    {isAdmin ? (
                        <div className="flex flex-wrap gap-2">
                            <ConfirmDialog
                                title={`Pause ${active.length} active job(s)?`}
                                description="Each running agent is told to stop safely. Queued jobs will not be claimed. Nothing is deleted."
                                confirmLabel="Pause active jobs"
                                onConfirm={() => pauseAll.mutate()}
                            >
                                <Button type="button" variant="outline" disabled={!active.length || pauseAll.isPending}><PauseIcon /> Pause all active jobs</Button>
                            </ConfirmDialog>
                            <ConfirmDialog
                                title={`Disable ${enabledSchedules.length} schedule(s)?`}
                                description="No new jobs will be queued by these schedules. They keep their history and can be enabled again."
                                confirmLabel="Disable schedules"
                                onConfirm={() => disableSchedules.mutate()}
                            >
                                <Button type="button" variant="outline" disabled={!enabledSchedules.length || disableSchedules.isPending}><BanIcon /> Disable all schedules</Button>
                            </ConfirmDialog>
                        </div>
                    ) : (
                        <Notice tone="info">You can follow the checklist; only an administrator can pause jobs or change schedules.</Notice>
                    )}
                    <p className="text-xs text-muted-foreground">Scope: the {jobs.data?.jobs.length ?? 0} most recent jobs on this page and every schedule. There is no endpoint to stop work that is not listed here.</p>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Active jobs</CardTitle>
                    <CardDescription>Pause keeps the workspace for inspection. Cancel is final.</CardDescription>
                </CardHeader>
                <CardContent>
                    {!ready || jobs.isLoading ? <ListSkeleton rows={4} /> : jobs.isError ? (
                        <Notice tone="err" title="Could not load jobs">{jobs.error instanceof Error ? jobs.error.message : 'Try again.'}</Notice>
                    ) : !active.length ? (
                        <p className="text-sm text-muted-foreground">No queued or running jobs in the recent list.</p>
                    ) : (
                        <ul className="grid gap-2">
                            {active.map((job) => (
                                <li key={job.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3">
                                    <div className="min-w-0 flex-1">
                                        <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="truncate font-medium hover:underline">
                                            {job.issueTitle ?? job.sourceRef}
                                        </Link>
                                        <p className="truncate text-xs text-muted-foreground">{job.repositoryFullName} · {job.sourceRef} · started {relativeTime(job.startedAt ?? job.createdAt)}</p>
                                    </div>
                                    <StatusBadge tone="info" pulse>{job.state.replace(/_/g, ' ').toLowerCase()}</StatusBadge>
                                    {isAdmin ? (
                                        <div className="flex gap-1">
                                            <Button type="button" size="sm" variant="outline" onClick={() => pauseJob.mutate({ jobId: job.id })} disabled={pauseJob.isPending}><PauseIcon /> Pause</Button>
                                            <ConfirmDialog title="Cancel this job?" description="The agent stops where it is. Unpublished work is lost." confirmLabel="Cancel job" destructive onConfirm={() => cancelJob.mutate({ jobId: job.id })}>
                                                <Button type="button" size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={cancelJob.isPending}><CircleStopIcon /> Cancel</Button>
                                            </ConfirmDialog>
                                        </div>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Where the rest lives</CardTitle>
                    <CardDescription>Other safety controls that belong to other pages.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2 text-sm">
                    <p><Link to="/orchestrator" className="font-medium underline underline-offset-4">Activity</Link> — queue, workers and health when you need to know what is still running.</p>
                    <p><Link to="/schedules" className="font-medium underline underline-offset-4">Schedules</Link> — every recurring run, with its own switch and history.</p>
                    <p><Link to="/requests" className="font-medium underline underline-offset-4">Agent requests</Link> — pending and granted web, budget, secret and tool requests.</p>
                    <p><Link to="/access" className="font-medium underline underline-offset-4">People</Link> — who can sign in, and their roles.</p>
                    <p className="text-xs text-muted-foreground">Global web access is a platform setting; the safety console does not change it. <Badge variant="outline" className="ml-1 font-normal">Settings → Web access</Badge></p>
                </CardContent>
            </Card>
        </div>
    );
}
