import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ScanSearchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, ListSkeleton, Notice, SelectField, Stat, StatusBadge } from '@/components/app/kit';
import { BlockedEvents } from '@/components/safety/blocked-events';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { buildAudit, CATEGORY_LABEL, type AuditableEvent, type SafetyCategory } from '@/lib/safety-console';

const SCAN_LIMIT = 20;

export function SafetyAuditPanel() {
    const [category, setCategory] = useState<SafetyCategory | 'all'>('all');
    const jobs = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 40 } }), refetchInterval: 60_000 });
    const capabilities = useQuery({ ...orpc.capabilities.overview.queryOptions({ input: {} }), refetchInterval: 60_000 });

    const recent = useMemo(() => (jobs.data?.jobs ?? []).slice(0, SCAN_LIMIT), [jobs.data]);
    const scan = useMutation({
        mutationFn: async () => {
            const settled = await Promise.allSettled(recent.map((job) => orpc.agentJobs.events.call({ jobId: job.id, limit: 200, tail: true })));
            const eventsByJob: Record<string, AuditableEvent[]> = {};
            let failures = 0;
            settled.forEach((result, index) => {
                const job = recent[index];
                if (!job) return;
                if (result.status === 'fulfilled') eventsByJob[job.id] = result.value.events;
                else failures += 1;
            });
            return { eventsByJob, failures };
        },
    });

    const findings = useMemo(() => {
        if (!scan.data) return [];
        const mapped = recent.map((job) => ({ id: job.id, title: job.issueTitle ?? job.sourceRef, state: job.state, repositoryFullName: job.repositoryFullName }));
        return buildAudit(mapped, scan.data.eventsByJob, 200);
    }, [recent, scan.data]);
    const counts = useMemo(() => {
        const totals = new Map<SafetyCategory, number>();
        for (const finding of findings) for (const entry of finding.categories) totals.set(entry, (totals.get(entry) ?? 0) + 1);
        return totals;
    }, [findings]);
    const shown = category === 'all' ? findings : findings.filter((finding) => finding.categories.includes(category));
    const pendingRequests = (capabilities.data?.requests ?? []).filter((request) => request.status === 'pending');
    const deniedRequests = (capabilities.data?.requests ?? []).filter((request) => request.status === 'denied');

    if (jobs.isLoading) return <ListSkeleton rows={5} />;
    if (jobs.isError) return <Notice tone="err" title="Could not load recent jobs">{jobs.error instanceof Error ? jobs.error.message : 'Try again in a moment.'}</Notice>;

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle>Audit of recent jobs</CardTitle>
                    <CardDescription>
                        Reads the event history of the {recent.length} most recent jobs and keeps the safety-relevant ones: errors, denied or refused
                        actions, access and capability requests, policy and egress blocks, and pauses. Nothing is changed.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <Button type="button" onClick={() => scan.mutate()} disabled={!recent.length || scan.isPending}>
                            <ScanSearchIcon /> {scan.isPending ? 'Reading events…' : `Scan ${recent.length} recent jobs`}
                        </Button>
                        {scan.data ? <span className="text-xs text-muted-foreground">Scanned {Object.keys(scan.data.eventsByJob).length} jobs{scan.data.failures ? `, ${scan.data.failures} unreadable` : ''}. Refresh to scan again.</span> : null}
                    </div>
                    {scan.isError ? <Notice tone="err" title="The scan failed">{scan.error instanceof Error ? scan.error.message : 'Try again.'}</Notice> : null}
                    {scan.data ? (
                        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
                            <Stat label="Findings" value={findings.length} tone={findings.length ? 'warn' : 'ok'} />
                            <Stat label="Errors" value={counts.get('error') ?? 0} tone={counts.get('error') ? 'err' : 'ok'} />
                            <Stat label="Denied or refused" value={counts.get('denied') ?? 0} tone={counts.get('denied') ? 'warn' : 'ok'} />
                            <Stat label="Access and capability" value={(counts.get('access') ?? 0) + (counts.get('capability') ?? 0)} tone={counts.get('access') || counts.get('capability') ? 'warn' : 'ok'} />
                        </div>
                    ) : null}
                </CardContent>
            </Card>

            {scan.data ? (
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Findings</CardTitle>
                        <CardDescription>Newest first. A message is the event's own text; open the job for the full transcript.</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3">
                        <SelectField value={category} placeholder="All categories" options={[{ value: 'all', label: 'All categories' }, ...(Object.keys(CATEGORY_LABEL) as SafetyCategory[]).map((value) => ({ value, label: CATEGORY_LABEL[value] }))]} onChange={(next) => setCategory((next || 'all') as SafetyCategory | 'all')} className="max-w-xs" />
                        {!shown.length ? (
                            <EmptyState title="No matching safety events">The scanned jobs have no errors, denials or safety-relevant requests{category === 'all' ? '' : ' in this category'}.</EmptyState>
                        ) : (
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>When</TableHead>
                                        <TableHead>Job</TableHead>
                                        <TableHead>Event</TableHead>
                                        <TableHead>Categories</TableHead>
                                        <TableHead>Message</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {shown.map((finding) => (
                                        <TableRow key={`${finding.jobId}:${finding.eventId}`}>
                                            <TableCell className="whitespace-nowrap text-muted-foreground">{relativeTime(finding.at)}</TableCell>
                                            <TableCell className="max-w-[16rem]">
                                                <Link to="/jobs/$jobId" params={{ jobId: finding.jobId }} className="block truncate font-medium hover:underline">{finding.jobTitle}</Link>
                                                <span className="block truncate text-xs text-muted-foreground">{finding.jobState.toLowerCase()} · {finding.repositoryFullName}</span>
                                            </TableCell>
                                            <TableCell className="font-mono text-xs">{finding.type}</TableCell>
                                            <TableCell>
                                                <span className="flex flex-wrap gap-1">
                                                    {finding.categories.length ? finding.categories.map((entry) => (
                                                        <StatusBadge key={entry} tone={entry === 'error' ? 'err' : entry === 'kill' ? 'info' : 'warn'}>{CATEGORY_LABEL[entry]}</StatusBadge>
                                                    )) : <Badge variant="outline" className="font-normal">{finding.level}</Badge>}
                                                </span>
                                            </TableCell>
                                            <TableCell className="max-w-[32rem] truncate" title={finding.message}>{finding.message}</TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </CardContent>
                </Card>
            ) : null}

            <BlockedEvents findings={findings} />

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Access and capability requests</CardTitle>
                    <CardDescription>Pending and denied requests are where an agent tried to get more than it was given.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    {capabilities.isLoading ? <ListSkeleton rows={3} /> : capabilities.isError ? (
                        <Notice tone="err" title="Could not load requests">{capabilities.error instanceof Error ? capabilities.error.message : 'Try again.'}</Notice>
                    ) : !pendingRequests.length && !deniedRequests.length ? (
                        <p className="text-sm text-muted-foreground">No pending or denied capability requests.</p>
                    ) : (
                        <ul className="grid gap-2">
                            {[...pendingRequests, ...deniedRequests].slice(0, 20).map((request) => (
                                <li key={request.id} className="grid gap-1 rounded-md border p-3 text-sm">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <StatusBadge tone={request.status === 'pending' ? 'warn' : 'err'}>{request.status}</StatusBadge>
                                        <span className="font-medium">{request.kind.replace(/_/g, ' ')}</span>
                                        <Link to="/jobs/$jobId" params={{ jobId: request.jobId }} className="truncate text-muted-foreground hover:underline">{request.jobTitle}</Link>
                                        <span className="ml-auto text-xs text-muted-foreground">{relativeTime(request.createdAt)}</span>
                                    </div>
                                    <p className="text-muted-foreground">{request.reason}</p>
                                    {request.note ? <p className="text-xs text-muted-foreground">{request.decidedBy}: {request.note}</p> : null}
                                </li>
                            ))}
                        </ul>
                    )}
                    <p className="text-xs text-muted-foreground">Decide on these in <Link to="/requests" className="underline underline-offset-4">Agent requests</Link>.</p>
                </CardContent>
            </Card>
        </div>
    );
}
