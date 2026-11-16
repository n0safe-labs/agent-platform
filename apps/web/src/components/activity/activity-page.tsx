import { useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import { AlertTriangleIcon, CalendarClockIcon, InboxIcon, RadioTowerIcon, WorkflowIcon } from 'lucide-react';
import type { AppContract } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, PageHeader } from '@/components/app/kit';
import { useAuth } from '@/lib/auth';
import { LiveTakeover } from './live-takeover';
import { TeamDigests } from './team-digests';
import { PageError, PageLoading } from '@/components/app/states';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

type Outputs = InferContractRouterOutputs<AppContract>;
type ActivityData = Outputs['insights']['activity'];
type Kind = ActivityData['notifications'][number]['kind'];

const KINDS: Array<{ value: Kind; label: string; icon: ReactNode }> = [
    { value: 'failed-job', label: 'Failed jobs', icon: <AlertTriangleIcon /> },
    { value: 'workflow', label: 'Paused or failed workflows', icon: <WorkflowIcon /> },
    { value: 'approval', label: 'Waiting approvals', icon: <InboxIcon /> },
    { value: 'schedule', label: 'Overdue schedules', icon: <CalendarClockIcon /> },
];

/** Notification centre: everything that failed, stalled or is overdue, newest first, with a way to each page. */
export function ActivityPage() {
    const { isAdmin } = useAuth();
    const activity = useQuery({ ...orpc.insights.activity.queryOptions({ input: { limit: 60 } }), refetchInterval: 30_000 });
    const [kind, setKind] = useState<Kind | 'all'>('all');
    const data = activity.data as ActivityData | undefined;
    const notifications = data?.notifications ?? [];
    const visible = kind === 'all' ? notifications : notifications.filter((notification) => notification.kind === kind);

    return (
        <div className="grid gap-6">
            <PageHeader title="Activity" description="Failed jobs, paused or failed workflows, waiting approvals and schedules whose next run is overdue. Newest first." />

            <LiveTakeover />
            <TeamDigests canSend={isAdmin} />

            {activity.isLoading ? (
                <PageLoading rows={4} />
            ) : activity.isError ? (
                <PageError title="Activity is unavailable" error={activity.error} onRetry={() => void activity.refetch()} />
            ) : (
                <>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        {KINDS.map((entry) => (
                            <Card
                                key={entry.value}
                                role="button"
                                tabIndex={0}
                                aria-pressed={kind === entry.value}
                                className={cn('cursor-pointer transition-colors focus-visible:ring-2 focus-visible:ring-ring', kind === entry.value && 'border-primary')}
                                onClick={() => setKind(kind === entry.value ? 'all' : entry.value)}
                                onKeyDown={(event) => {
                                    if (event.key !== 'Enter' && event.key !== ' ') return;
                                    event.preventDefault();
                                    setKind(kind === entry.value ? 'all' : entry.value);
                                }}
                            >
                                <CardHeader className="pb-2">
                                    <CardTitle className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                                        <span className="text-foreground">{entry.icon}</span>
                                        {entry.label}
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="flex items-end justify-between">
                                    <span className="text-3xl font-semibold tabular-nums">{data?.counts[entry.value] ?? 0}</span>
                                    {kind === entry.value ? <Badge variant="secondary">Filtered</Badge> : null}
                                </CardContent>
                            </Card>
                        ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant={kind === 'all' ? 'default' : 'outline'} onClick={() => setKind('all')}>
                            <RadioTowerIcon />All <Badge variant="secondary">{data?.total ?? 0}</Badge>
                        </Button>
                        {KINDS.map((entry) => (
                            <Button key={entry.value} size="sm" variant={kind === entry.value ? 'default' : 'outline'} onClick={() => setKind(entry.value)}>
                                {entry.label}
                            </Button>
                        ))}
                    </div>

                    {!visible.length ? (
                        <EmptyState icon={<RadioTowerIcon />} title={kind === 'all' ? 'Nothing needs attention' : 'Nothing of this kind'}>
                            {kind === 'all' ? 'No failed job, stuck workflow, waiting approval or overdue schedule right now.' : 'Clear the filter to see the other kinds.'}
                        </EmptyState>
                    ) : (
                        <ul className="grid gap-2">
                            {visible.map((notification) => {
                                const meta = KINDS.find((entry) => entry.value === notification.kind);
                                return (
                                    <li key={notification.id}>
                                        <Link to={notification.link as never} className="flex items-start gap-3 rounded-md border p-3 transition-colors hover:bg-accent">
                                            <span className="mt-0.5 text-muted-foreground">{meta?.icon}</span>
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate font-medium">{notification.title}</span>
                                                <span className="block truncate text-sm text-muted-foreground">{notification.detail || 'No further detail.'}</span>
                                            </span>
                                            <span className="shrink-0 text-xs text-muted-foreground" title={notification.at}>{relativeTime(notification.at)}</span>
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </>
            )}
        </div>
    );
}
