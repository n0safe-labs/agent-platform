import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangleIcon, ArrowUpRightIcon, AtSignIcon, BellRingIcon, CalendarClockIcon, CheckCheckIcon, ClipboardCheckIcon, InboxIcon, MailOpenIcon } from 'lucide-react';
import type { NotificationKind } from '@agent-platform/api-contracts/modules/notifications';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, Notice, PageHeader, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { NOTIFICATION_KIND, NOTIFICATION_KINDS, filterNotifications, groupNotifications, isUnread, notificationTarget } from '@/lib/notifications';
import type { NotificationFilter } from '@/lib/notifications';
import { cn } from '@/lib/utils';

const ICONS: Record<NotificationKind, ReactNode> = {
    approval: <InboxIcon />,
    failure: <AlertTriangleIcon />,
    review: <ClipboardCheckIcon />,
    schedule: <CalendarClockIcon />,
    mention: <AtSignIcon />,
    digest: <BellRingIcon />,
};

const TONE: Record<NotificationKind, string> = {
    approval: 'border-info/40 bg-info/5',
    failure: 'border-destructive/40 bg-destructive/5',
    review: 'border-accent/40 bg-accent/5',
    schedule: 'border-warning/40 bg-warning/5',
    mention: 'border-primary/40 bg-primary/5',
    digest: 'border-border bg-muted/40',
};

/** The per-person inbox: one timeline, unread-first filtering, per-kind labels and real targets only. */
export function NotificationCentre() {
    const queryClient = useQueryClient();
    const [filter, setFilter] = useState<NotificationFilter>({ unreadOnly: false, kind: 'all' });

    const inbox = useQuery({
        ...orpc.notifications.inbox.queryOptions({ input: { limit: 200 } }),
        refetchInterval: 30_000,
    });
    const badge = useQuery({ ...orpc.notifications.badge.queryOptions({ input: {} }), refetchInterval: 30_000 });
    const unread = badge.data?.unread ?? inbox.data?.unread ?? 0;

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

    const items = inbox.data?.items ?? [];
    const visible = useMemo(() => filterNotifications(inbox.data?.items ?? [], filter), [inbox.data, filter]);
    const groups = useMemo(() => groupNotifications(visible), [visible]);

    const retry = () => {
        void inbox.refetch();
        void badge.refetch();
    };

    return (
        <div className="grid gap-4">
            <PageHeader
                title="Notifications"
                description="Approvals, failures, finished reviews, overdue schedules, mentions and digests. Read state is yours alone."
                actions={
                    <Button size="sm" variant="outline" disabled={!unread || markAll.isPending} onClick={() => markAll.mutate()}>
                        <CheckCheckIcon /> Mark all read
                    </Button>
                }
            />

            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter notifications">
                <Button size="sm" variant={filter.unreadOnly ? 'outline' : 'default'} onClick={() => setFilter((current) => ({ ...current, unreadOnly: false }))}>All</Button>
                <Button size="sm" variant={filter.unreadOnly ? 'default' : 'outline'} onClick={() => setFilter((current) => ({ ...current, unreadOnly: true }))}>
                    Unread{unread ? ` (${unread})` : ''}
                </Button>
                <span className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
                <Button size="sm" variant={filter.kind === 'all' ? 'secondary' : 'ghost'} onClick={() => setFilter((current) => ({ ...current, kind: 'all' }))}>Every kind</Button>
                {NOTIFICATION_KINDS.map((kind) => (
                    <Button
                        key={kind}
                        size="sm"
                        variant={filter.kind === kind ? 'secondary' : 'ghost'}
                        onClick={() => setFilter((current) => ({ ...current, kind: current.kind === kind ? 'all' : kind }))}
                    >
                        {NOTIFICATION_KIND[kind].plural}
                    </Button>
                ))}
            </div>

            {inbox.isLoading ? (
                <Notice tone="info" title="Loading your notifications">Reading the inbox…</Notice>
            ) : inbox.isError ? (
                <Notice tone="err" title="Your notifications could not be loaded">
                    <span className="block">{inbox.error instanceof Error ? inbox.error.message : 'Try again in a moment.'}</span>
                    <Button size="sm" variant="outline" className="mt-2" onClick={retry}>Retry</Button>
                </Notice>
            ) : !items.length ? (
                <EmptyState icon={<MailOpenIcon />} title="Nothing waiting">
                    Approvals, failures, reviews, overdue schedules and mentions appear here as they happen.
                </EmptyState>
            ) : !visible.length ? (
                <EmptyState
                    icon={<MailOpenIcon />}
                    title={filter.unreadOnly ? 'Nothing unread' : `Nothing of this kind`}
                    action={<Button size="sm" variant="outline" onClick={() => setFilter({ unreadOnly: false, kind: 'all' })}>Show everything</Button>}
                >
                    {filter.unreadOnly ? 'Every notification has been read.' : 'This kind has no notifications right now.'}
                </EmptyState>
            ) : (
                <div className="grid gap-6">
                    {groups.map((group) => (
                        <section key={group.id} className="grid gap-2" aria-label={group.label}>
                            <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{group.label}</h2>
                            <ul className="grid gap-2">
                                {group.items.map((item) => {
                                    const target = notificationTarget(item);
                                    const meta = NOTIFICATION_KIND[item.kind];
                                    const title = (
                                        <span className="min-w-0 font-medium break-words">{item.title}</span>
                                    );
                                    return (
                                        <li
                                            key={item.id}
                                            className={cn(
                                                'flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-start sm:gap-3',
                                                TONE[item.kind],
                                                isUnread(item) && 'ring-1 ring-primary/30',
                                            )}
                                        >
                                            <span className="hidden shrink-0 text-muted-foreground sm:mt-0.5 sm:block" aria-hidden="true">
                                                <span className="[&_svg]:size-4">{ICONS[item.kind]}</span>
                                            </span>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <Badge variant="outline" className="h-5 text-[11px]">{meta.label}</Badge>
                                                    {target?.external ? (
                                                        <a href={target.href} target="_blank" rel="noreferrer noopener" className="flex min-w-0 items-center gap-1 break-words underline-offset-4 hover:underline">
                                                            {title}<ArrowUpRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                                                        </a>
                                                    ) : target ? (
                                                        <Link to={target.href as never} className="flex min-w-0 items-center gap-1 break-words underline-offset-4 hover:underline">
                                                            {title}
                                                        </Link>
                                                    ) : (
                                                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                                                            {title}
                                                            <span className="text-xs text-muted-foreground">No target link</span>
                                                        </span>
                                                    )}
                                                    {isUnread(item) ? <Badge variant="secondary" className="h-5 text-[11px]">Unread</Badge> : null}
                                                </div>
                                                {item.detail ? <p className="mt-1 text-sm break-words text-muted-foreground">{item.detail}</p> : null}
                                                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                                                    <span>{item.project || 'No project'}</span>
                                                    <span aria-hidden="true">·</span>
                                                    <span title={item.at}>{relativeTime(item.at)}</span>
                                                    {item.actor ? <><span aria-hidden="true">·</span><span>by {item.actor}</span></> : null}
                                                </p>
                                            </div>
                                            {isUnread(item) ? (
                                                <div className="shrink-0">
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        className="w-full sm:w-auto"
                                                        disabled={markRead.isPending}
                                                        onClick={() => markRead.mutate([item.id])}
                                                        aria-label={`Mark read: ${item.title}`}
                                                    >
                                                        Mark read
                                                    </Button>
                                                </div>
                                            ) : null}
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    ))}
                </div>
            )}

            {inbox.data ? (
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm">This inbox</CardTitle>
                    </CardHeader>
                    <CardContent className="text-xs text-muted-foreground">
                        {inbox.data.total} stored · {inbox.data.unread} unread on the server · {visible.length} shown
                        {items.length < inbox.data.total ? ` · the newest ${items.length}` : ''}
                    </CardContent>
                </Card>
            ) : null}
        </div>
    );
}
