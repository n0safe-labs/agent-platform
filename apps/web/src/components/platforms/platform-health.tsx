import { useQuery } from '@tanstack/react-query';
import { ActivityIcon, ShieldAlertIcon, WebhookIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { EmptyState, Notice, StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

/** Read-only health of one integration: auth, last webhook, permission gaps and recent refusals. */
export function PlatformHealth({ platform, name }: { platform: string; name: string }) {
    const query = useQuery({
        ...orpc.codeHost.health.queryOptions({ input: { platform } }),
        staleTime: 60_000,
        retry: false,
    });
    if (query.isLoading) return <Skeleton className="h-32" />;
    if (query.isError) return <Notice tone="warn" title="Could not read the health of this platform">{query.error.message}</Notice>;
    const health = query.data?.platforms.find((row) => row.platform === platform);
    if (!health) return <EmptyState icon={<ActivityIcon />} title="No health reported">{name} has not reported its auth, webhook or permissions yet.</EmptyState>;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ActivityIcon className="size-4" />Integration health</CardTitle>
                <CardDescription>Read-only: auth, the last webhook delivery, permission gaps and recent refusals.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={health.auth.ok ? 'ok' : 'err'}>{health.auth.ok ? 'authenticated' : 'not authenticated'}</StatusBadge>
                    <span className="min-w-0 flex-1">{health.auth.message}</span>
                </div>
                <div className="grid gap-1">
                    <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><WebhookIcon className="size-3.5" />Webhook</h3>
                    {health.webhook ? (
                        <p className="flex flex-wrap items-center gap-2 text-xs">
                            <Badge variant="secondary" className="font-normal">{health.webhook.event}</Badge>
                            <StatusBadge tone={health.webhook.outcome === 'rejected' ? 'err' : health.webhook.outcome ? 'ok' : 'plain'}>{health.webhook.outcome ?? 'received'}</StatusBadge>
                            <span className="text-muted-foreground">{relativeTime(health.webhook.receivedAt)}</span>
                            {health.webhook.reason ? <span className="min-w-0 flex-1 truncate" title={health.webhook.reason}>{health.webhook.reason}</span> : null}
                        </p>
                    ) : <p className="text-xs text-muted-foreground">No delivery recorded yet.</p>}
                </div>
                <div className="grid gap-1">
                    <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ShieldAlertIcon className="size-3.5" />Permissions</h3>
                    {health.permissions.gaps.length ? (
                        <ul className="grid gap-1">
                            {health.permissions.gaps.map((gap) => (
                                <li key={gap.permission} className="text-xs"><span className="font-mono">{gap.permission}</span> · {gap.effect}</li>
                            ))}
                        </ul>
                    ) : <p className="text-xs text-muted-foreground">No gap reported.</p>}
                    {health.permissions.granted.length ? <p className="text-xs text-muted-foreground">Granted: {health.permissions.granted.join(', ')}</p> : null}
                </div>
                <div className="grid gap-1">
                    <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Recent errors</h3>
                    {health.recentErrors.length ? (
                        <ul className="grid gap-0.5 text-xs text-muted-foreground">
                            {health.recentErrors.map((error) => <li key={`${error.at}-${error.message}`}>{relativeTime(error.at)} · {error.message}</li>)}
                        </ul>
                    ) : <p className="text-xs text-muted-foreground">No recent error.</p>}
                </div>
            </CardContent>
        </Card>
    );
}
