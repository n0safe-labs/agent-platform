import { Link } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ClockIcon, CopyIcon, HistoryIcon, PencilIcon, PlayIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Switch } from '@n0safe-labs/ui/components/shadcn/switch';
import { ConfirmDialog, LoadingButton, StatusBadge } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { summariseTarget } from '@/lib/review-target';
import { relativeFuture, runStatusMeta } from '@/lib/schedules';

export type Schedule = InferContractRouterOutputs<AppContract>['schedules']['list']['schedules'][number];

const absolute = (iso: string, timezone: string) => {
    try {
        return new Date(iso).toLocaleString(undefined, { timeZone: timezone, dateStyle: 'full', timeStyle: 'long' });
    } catch {
        return new Date(iso).toLocaleString();
    }
};

export function ScheduleCard({ schedule, canWrite, running, selected, onSelect, onToggle, onRun, onEdit, onDuplicate, onDelete, onHistory }: {
    schedule: Schedule;
    canWrite: boolean;
    running: boolean;
    selected: boolean;
    onSelect: () => void;
    onToggle: (enabled: boolean) => void;
    onRun: () => void;
    onEdit: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onHistory: () => void;
}) {
    const last = runStatusMeta(schedule.lastStatus);
    const readOnly = canWrite ? undefined : 'Read-only access';
    return (
        <Card className={schedule.enabled ? undefined : 'opacity-80'}>
            <CardHeader>
                <div className="flex items-start gap-3">
                    {canWrite ? <Checkbox className="mt-1.5" checked={selected} onCheckedChange={onSelect} aria-label={`Select ${schedule.name}`} /> : null}
                    <div className="min-w-0 flex-1">
                        <CardTitle className="break-words text-base">{schedule.name}</CardTitle>
                        <CardDescription className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <ClockIcon className="size-3.5" />
                            <span className="font-medium text-foreground">{schedule.cronText}</span>
                            <span>· {schedule.timezone}</span>
                        </CardDescription>
                    </div>
                    <Switch checked={schedule.enabled} disabled={!canWrite} title={readOnly} aria-label={schedule.enabled ? 'Pause schedule' : 'Resume schedule'} onCheckedChange={onToggle} />
                </div>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
                <p className="break-words text-muted-foreground">
                    <Badge variant="secondary" className="mr-2">{schedule.mode}</Badge>
                    {schedule.playbookId ? 'Playbook run' : summariseTarget(schedule.target)} · {schedule.scope ?? schedule.repository ?? 'no project'}
                </p>
                <div className="grid gap-1 sm:grid-cols-2">
                    <p>
                        <span className="text-muted-foreground">Next run </span>
                        {schedule.nextRunAt ? <span title={absolute(schedule.nextRunAt, schedule.timezone)}>{relativeFuture(schedule.nextRunAt)}</span> : <span>{schedule.enabled ? '—' : 'paused'}</span>}
                    </p>
                    <p className="flex flex-wrap items-center gap-2">
                        <span className="text-muted-foreground">Last run</span>
                        <StatusBadge tone={last.tone}>{last.label}</StatusBadge>
                        {schedule.lastRunAt ? <span className="text-xs text-muted-foreground" title={new Date(schedule.lastRunAt).toLocaleString()}>{relativeTime(schedule.lastRunAt)}</span> : null}
                        {schedule.lastJobId ? <Link to="/jobs/$jobId" params={{ jobId: schedule.lastJobId }} className="text-xs underline underline-offset-4">job</Link> : null}
                    </p>
                </div>
                <p className="text-xs text-muted-foreground">{schedule.runCount} run{schedule.runCount === 1 ? '' : 's'} so far{schedule.overlap === 'allow' ? ' · overlapping runs allowed' : ''}</p>
                <div className="flex flex-wrap gap-2">
                    <LoadingButton size="sm" variant="outline" loading={running} disabled={!canWrite} title={readOnly} onClick={onRun}><PlayIcon />Run now</LoadingButton>
                    <Button size="sm" variant="outline" disabled={!canWrite} title={readOnly} onClick={onEdit}><PencilIcon />Edit</Button>
                    <Button size="sm" variant="outline" disabled={!canWrite} title={readOnly} onClick={onDuplicate}><CopyIcon />Duplicate</Button>
                    <Button size="sm" variant="outline" onClick={onHistory}><HistoryIcon />History</Button>
                    <ConfirmDialog title={`Delete “${schedule.name}”?`} description="The schedule and its history are removed. Jobs it already started are kept." confirmLabel="Delete" destructive onConfirm={onDelete}>
                        <Button size="sm" variant="ghost" disabled={!canWrite} title={readOnly} aria-label={`Delete ${schedule.name}`}><Trash2Icon /></Button>
                    </ConfirmDialog>
                </div>
            </CardContent>
        </Card>
    );
}
