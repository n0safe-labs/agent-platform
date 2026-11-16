import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { InboxIcon, RotateCwIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { CopyField, EmptyState, Notice, StatusBadge, toast, type Tone } from '@/components/app/kit';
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

type Delivery = {
    deliveryId: string;
    event: string;
    action: string | null;
    repositoryFullName: string | null;
    outcome: string | null;
    reason: string | null;
    jobId: string | null;
    receivedAt: string;
};

/** Recent deliveries and what the trigger policy did with each: the "why did nothing happen?" view. */
export function DeliveryLog({ platformId }: { platformId?: string }) {
    const [filter, setFilter] = useState<'all' | 'ignored' | 'rejected'>('all');
    const [selected, setSelected] = useState<Delivery | null>(null);
    const log = useQuery({
        ...orpc.codeHost.deliveries.queryOptions({ input: { platform: platformId, limit: 25, ...(filter === 'all' ? {} : { outcome: filter }) } }),
        enabled: Boolean(platformId),
        refetchInterval: 20_000,
    });
    const replay = useMutation(
        orpc.codeHost.replayDelivery.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'The delivery could not be re-parsed');
                else toast.success(`Re-parsed: ${result.events.map((event) => event.type).join(', ') || 'no event'}`);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const rows = log.data?.deliveries ?? [];

    return (
        <Card>
            <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <CardTitle>Recent arrivals</CardTitle>
                        <CardDescription>What the platform announced, and what the bot did about it. An ignored or refused delivery says why, so a silence is never a mystery.</CardDescription>
                    </div>
                    <select aria-label="Show deliveries" className="h-8 rounded-md border bg-background px-2 text-xs" value={filter} onChange={(event) => setFilter(event.target.value as 'all' | 'ignored' | 'rejected')}>
                        <option value="all">All outcomes</option>
                        <option value="ignored">Ignored only</option>
                        <option value="rejected">Refused only</option>
                    </select>
                </div>
            </CardHeader>
            <CardContent className="px-0">
                {log.isLoading ? (
                    <div className="grid gap-2 px-6"><Skeleton className="h-5" /><Skeleton className="h-5" /></div>
                ) : log.isError ? (
                    <div className="px-6"><Notice tone="err" title="Could not load the deliveries">{log.error.message}</Notice></div>
                ) : !rows.length ? (
                    <div className="px-6">
                        <EmptyState icon={<InboxIcon />} title={filter === 'all' ? 'Nothing has arrived yet' : `No ${filter} delivery`}>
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
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                                                    <Button size="xs" variant="ghost" onClick={() => { setSelected(row); replay.reset(); }}>Details</Button>
                                                </div>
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
            <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open) setSelected(null); }}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{selected?.event}{selected?.action ? `.${selected.action}` : ''}</DialogTitle>
                        <DialogDescription>Payload summary and a re-parse of the stored delivery through the plugin&apos;s parser.</DialogDescription>
                    </DialogHeader>
                    {selected ? (
                        <div className="grid gap-2 text-sm">
                            <dl className="grid grid-cols-[8rem_1fr] gap-1 text-xs">
                                <dt className="text-muted-foreground">Delivery</dt><dd className="font-mono break-all">{selected.deliveryId}</dd>
                                <dt className="text-muted-foreground">Where</dt><dd>{selected.repositoryFullName ?? '—'}</dd>
                                <dt className="text-muted-foreground">When</dt><dd>{new Date(selected.receivedAt).toLocaleString()} ({relativeTime(selected.receivedAt)})</dd>
                                <dt className="text-muted-foreground">Outcome</dt><dd>{selected.outcome ?? 'received'}</dd>
                                <dt className="text-muted-foreground">Reason</dt><dd>{selected.reason ?? '—'}</dd>
                                <dt className="text-muted-foreground">Summary</dt><dd>{replay.data?.payloadSummary ?? 'Re-parse to read the payload summary'}</dd>
                            </dl>
                            {replay.data ? (
                                replay.data.ok ? (
                                    <ul className="grid gap-1 rounded-md border p-2 text-xs">
                                        {replay.data.events.length ? replay.data.events.map((event, index) => (
                                            <li key={`${event.type}-${index}`}><StatusBadge tone="plain">{event.type}</StatusBadge> <span className="text-muted-foreground">{event.summary}</span></li>
                                        )) : <li className="text-muted-foreground">The parser produced no event.</li>}
                                    </ul>
                                ) : <Notice tone="err" title="Could not re-parse">{replay.data.message}</Notice>
                            ) : null}
                            <p className="text-xs text-muted-foreground">Replay only re-parses: deliveries stay deduplicated by id, so no new job starts. GitHub keeps its own delivery log for 30 days.</p>
                        </div>
                    ) : null}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setSelected(null)}>Close</Button>
                        <Button
                            disabled={!selected || replay.isPending || Boolean(selected?.deliveryId.includes(':refused:'))}
                            title={selected?.deliveryId.includes(':refused:') ? 'A refused delivery never reached the parser, so there is no payload to replay' : undefined}
                            onClick={() => selected && replay.mutate({ platform: platformId, deliveryId: selected.deliveryId })}
                        ><RotateCwIcon />Re-parse</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
    );
}
