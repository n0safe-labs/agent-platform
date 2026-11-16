import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { CopyField, EmptyState, ListSkeleton, Notice } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';
import { relativeTime } from '@/lib/format';

type Delivery = {
    deliveryId: string;
    receivedAt: string;
    event: string;
    outcome: 'accepted' | 'ignored';
    reason: string | null;
    title: string | null;
    scope: string | null;
};

/** The generic webhook's own delivery log and the two ways to sign a call. Read-only, straight from the plugin. */
export function WebhookLogCard({ enabled = true }: { enabled?: boolean }) {
    const url = `${apiBaseUrl.replace(/\/+$/, '')}/webhooks/inbound-webhook`;
    const log = useQuery({
        queryKey: ['webhook-deliveries'],
        enabled,
        refetchInterval: 20_000,
        queryFn: async (): Promise<Delivery[]> => {
            const response = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/plugins/inbound-webhook/deliveries`, { credentials: 'include' });
            if (!response.ok) throw new Error(`Delivery log answered ${response.status}`);
            const body = (await response.json()) as { deliveries?: Delivery[] };
            return body.deliveries ?? [];
        },
    });
    const rows = log.data ?? [];
    return (
        <Card>
            <CardHeader>
                <CardTitle>Generic webhook</CardTitle>
                <CardDescription>Any service can POST JSON here. A template turns the payload into a job; every delivery is verified and logged.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <CopyField value={url} />
                <div className="text-xs text-muted-foreground">
                    Sign with <code>X-Webhook-Signature: sha256=&lt;hmac of the body&gt;</code> (or append <code>?token=&lt;secret&gt;</code>). Configure the secret, template and default project on the Platforms page.
                </div>
                {log.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : rows.length ? (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>When</TableHead>
                                <TableHead>Event</TableHead>
                                <TableHead>Outcome</TableHead>
                                <TableHead>Job</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {rows.map((row) => (
                                <TableRow key={row.deliveryId}>
                                    <TableCell>{relativeTime(row.receivedAt)}</TableCell>
                                    <TableCell className="font-mono text-xs">{row.event}</TableCell>
                                    <TableCell>{row.outcome === 'accepted' ? `Accepted · ${row.scope ?? ''}` : `Ignored · ${row.reason ?? ''}`}</TableCell>
                                    <TableCell>{row.title ?? '—'}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                ) : (
                    <EmptyState title="No deliveries yet">Nothing has been posted to the webhook since this server started keeping its log.</EmptyState>
                )}
                {log.isError ? <Notice tone="warn" title="Could not read the delivery log">{log.error.message}</Notice> : null}
            </CardContent>
        </Card>
    );
}
