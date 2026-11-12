import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { InboxIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { CopyField, EmptyState, Notice, StatusBadge, type Tone } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

/** The address the platform must call. */
export function WebhookCard({ platformId, platformName, webhookUrl, hint }: { platformId?: string; platformName: string; webhookUrl: string | null; hint: string | null }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle>How it hears about work</CardTitle>
                <CardDescription>{platformName} tells this server when something is mentioned, labelled or assigned. The bot says nothing until that announcement arrives.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                {webhookUrl ? (
                    <>
                        <p className="text-sm text-muted-foreground">Register this address as the webhook/automation URL on {platformName}:</p>
                        <CopyField value={webhookUrl} />
                        <p className="text-xs text-muted-foreground">
                            Only <code>/webhooks/{platformId ?? '…'}</code> is exposed publicly; the dashboard, the API and sign-in stay private. A signature or token check refuses anything that is not really {platformName}.
                        </p>
                        {hint ? <Notice tone="info" title="On the platform">{hint}</Notice> : null}
                    </>
                ) : (
                    <Notice tone="warn" title="This server has no public address yet">
                        {platformName} can only deliver to a public https address, so nothing will reach the bot until <code>PUBLIC_API_URL</code> points at a tunnel or a domain (then restart).
                    </Notice>
                )}
            </CardContent>
        </Card>
    );
}

const OUTCOME_LABEL: Record<string, { label: string; tone: Tone }> = {
    created: { label: 'Job created', tone: 'ok' },
    refreshed: { label: 'Directory refreshed', tone: 'plain' },
    answered: { label: 'Answered the agent', tone: 'ok' },
    ignored: { label: 'Ignored', tone: 'warn' },
    rejected: { label: 'Refused', tone: 'err' },
};

/** Recent deliveries and what the trigger policy did with each: the "why did nothing happen?" view. */
export function DeliveryLog({ platformId }: { platformId?: string }) {
    const log = useQuery({
        ...orpc.codeHost.deliveries.queryOptions({ input: { platform: platformId, limit: 15 } }),
        enabled: Boolean(platformId),
        refetchInterval: 20_000,
    });
    const rows = log.data?.deliveries ?? [];

    return (
        <Card>
            <CardHeader>
                <CardTitle>Recent arrivals</CardTitle>
                <CardDescription>What the platform announced, and what the bot did about it. An ignored or refused delivery says why, so a silence is never a mystery.</CardDescription>
            </CardHeader>
            <CardContent className="px-0">
                {log.isLoading ? (
                    <div className="grid gap-2 px-6"><Skeleton className="h-5" /><Skeleton className="h-5" /></div>
                ) : log.isError ? (
                    <div className="px-6"><Notice tone="err" title="Could not load the deliveries">{log.error.message}</Notice></div>
                ) : !rows.length ? (
                    <div className="px-6">
                        <EmptyState icon={<InboxIcon />} title="Nothing has arrived yet">
                            {platformId ? 'Mention the bot, apply its label, or assign it work; each delivery shows up here within seconds.' : 'Set up a bot first.'}
                        </EmptyState>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <Table>
                            <TableHeader>
                                <TableRow><TableHead className="pl-6">When</TableHead><TableHead>Event</TableHead><TableHead>Where</TableHead><TableHead className="pr-6">What happened</TableHead></TableRow>
                            </TableHeader>
                            <TableBody>
                                {rows.map((row) => {
                                    const meta = row.outcome ? (OUTCOME_LABEL[row.outcome] ?? { label: row.outcome, tone: 'plain' as const }) : { label: 'Received', tone: 'plain' as const };
                                    return (
                                        <TableRow key={row.deliveryId}>
                                            <TableCell className="pl-6 whitespace-nowrap text-muted-foreground">{relativeTime(row.receivedAt)}</TableCell>
                                            <TableCell>
                                                <div className="font-medium">{row.event}{row.action ? `.${row.action}` : ''}</div>
                                                {row.repositoryFullName ? <div className="text-xs text-muted-foreground">{row.repositoryFullName}</div> : null}
                                            </TableCell>
                                            <TableCell>{row.jobId ? <Link to="/jobs/$jobId" params={{ jobId: row.jobId }} className="font-medium underline-offset-4 hover:underline">Open the job</Link> : <span className="text-muted-foreground">—</span>}</TableCell>
                                            <TableCell className="pr-6 whitespace-normal">
                                                <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                                                {row.reason ? <div className="mt-1 text-xs text-muted-foreground">{row.reason}</div> : null}
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
