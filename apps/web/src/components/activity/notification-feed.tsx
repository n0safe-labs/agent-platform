import { useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangleIcon, AtSignIcon, BellRingIcon, CalendarClockIcon, CheckCheckIcon, ClipboardCheckIcon, InboxIcon, MailOpenIcon } from 'lucide-react';
import type { NotificationKind } from '@agent-platform/api-contracts/modules/notifications';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, Notice, SwitchField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

const ICONS: Record<NotificationKind, ReactNode> = {
    approval: <InboxIcon />,
    failure: <AlertTriangleIcon />,
    review: <ClipboardCheckIcon />,
    schedule: <CalendarClockIcon />,
    mention: <AtSignIcon />,
    digest: <BellRingIcon />,
};

const FILTERS: Array<{ value: NotificationKind | 'all'; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'approval', label: 'Approvals' },
    { value: 'failure', label: 'Failures' },
    { value: 'review', label: 'Reviews' },
    { value: 'schedule', label: 'Schedules' },
    { value: 'mention', label: 'Mentions' },
    { value: 'digest', label: 'Digests' },
];

/** The per-person in-app inbox: persisted unread items, filters, and mark-read. Read state lives on the server. */
export function NotificationFeed() {
    const queryClient = useQueryClient();
    const [kind, setKind] = useState<NotificationKind | 'all'>('all');
    const [unreadOnly, setUnreadOnly] = useState(false);

    const inbox = useQuery({
        ...orpc.notifications.inbox.queryOptions({ input: { limit: 100, kind: kind === 'all' ? undefined : kind, unreadOnly } }),
        refetchInterval: 30_000,
    });
    const badge = useQuery({ ...orpc.notifications.badge.queryOptions({ input: {} }), refetchInterval: 30_000 });
    const data = inbox.data;
    const unread = badge.data?.unread ?? data?.unread ?? 0;

    const refresh = () => invalidateRouters(queryClient, 'notifications');
    const markRead = useMutation({
        mutationFn: (ids: string[]) => orpc.notifications.markRead.call({ ids }),
        onSuccess: refresh,
        onError: (error) => toast.error(error.message),
    });
    const markAll = useMutation({
        mutationFn: () => orpc.notifications.markAllRead.call({}),
        onSuccess: (result) => {
            toast.success(result.updated ? `Marked ${result.updated} read` : 'Nothing was unread');
            void refresh();
        },
        onError: (error) => toast.error(error.message),
    });

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                        <MailOpenIcon className="size-4" /> Your notifications
                        {unread ? <Badge className="h-5 min-w-5 justify-center px-1.5 text-xs">{unread} unread</Badge> : null}
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">Approvals, failures, finished reviews, overdue schedules and mentions. Read state is yours alone.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <SwitchField checked={unreadOnly} onChange={setUnreadOnly} label="Unread only" />
                    <Button size="sm" variant="outline" disabled={!unread || markAll.isPending} onClick={() => markAll.mutate()}>
                        <CheckCheckIcon /> Mark all read
                    </Button>
                </div>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    {FILTERS.map((filter) => (
                        <Button key={filter.value} size="sm" variant={kind === filter.value ? 'default' : 'outline'} onClick={() => setKind(filter.value)}>
                            {filter.label}
                        </Button>
                    ))}
                </div>

                {inbox.isLoading ? (
                    <p className="text-sm text-muted-foreground">Loading your notifications…</p>
                ) : inbox.isError ? (
                    <Notice tone="err" title="Your notifications could not be loaded">
                        {inbox.error instanceof Error ? inbox.error.message : 'Try again in a moment.'}
                    </Notice>
                ) : !data?.items.length ? (
                    <EmptyState icon={<MailOpenIcon />} title={unreadOnly ? 'Nothing unread' : kind === 'all' ? 'Nothing to read' : 'Nothing of this kind'}>
                        {unreadOnly ? 'Every notification has been read.' : 'Approvals, failures, reviews and overdue schedules appear here as they happen.'}
                    </EmptyState>
                ) : (
                    <ul className="grid gap-2">
                        {data.items.map((item) => (
                            <li key={item.id} className={cn('flex items-start gap-3 rounded-md border p-3', !item.readAt && 'border-primary/40 bg-primary/5')}>
                                <span className="mt-0.5 text-muted-foreground" aria-hidden="true">
                                    <span className="[&_svg]:size-4">{ICONS[item.kind]}</span>
                                </span>
                                <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Link to={item.link as never} className="min-w-0 truncate font-medium underline-offset-4 hover:underline">
                                            {item.title}
                                        </Link>
                                        {!item.readAt ? <Badge variant="secondary" className="h-5 text-[11px]">New</Badge> : null}
                                    </div>
                                    <p className="truncate text-sm text-muted-foreground">{item.detail || item.project || 'No further detail.'}</p>
                                </div>
                                <span className="shrink-0 text-xs text-muted-foreground" title={item.at}>{relativeTime(item.at)}</span>
                                {item.readAt ? null : (
                                    <Button size="sm" variant="ghost" disabled={markRead.isPending} onClick={() => markRead.mutate([item.id])} aria-label={`Mark read: ${item.title}`}>
                                        Mark read
                                    </Button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
                {data ? (
                    <p className="text-xs text-muted-foreground">
                        {data.total} stored · {data.unread} unread{data.items.length < data.total ? ` · showing ${data.items.length}` : ''}
                    </p>
                ) : null}
            </CardContent>
        </Card>
    );
}
