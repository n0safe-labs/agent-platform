import { useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { DownloadIcon, SearchIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ListSkeleton, Notice, SelectField, StatusBadge, SwitchField, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime, STATE_META } from '@/lib/format';

interface Entry {
    id: string;
    at: string;
    source: 'settings' | 'job' | 'delivery' | 'event';
    actor: string;
    action: string;
    detail: string;
    ref: string;
}

const SOURCE_OPTIONS = [
    { value: 'all', label: 'Everything' },
    { value: 'settings', label: 'Settings changes' },
    { value: 'job', label: 'Jobs' },
    { value: 'delivery', label: 'Webhook deliveries' },
    { value: 'event', label: 'Job events' },
];

const SINCE_OPTIONS = [
    { value: 'all', label: 'All time' },
    { value: '24h', label: 'Last 24 hours' },
    { value: '7d', label: 'Last 7 days' },
    { value: '30d', label: 'Last 30 days' },
];

const WINDOW_MS: Record<string, number> = { '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 };

function csv(rows: Entry[]): string {
    // Quote every cell and neutralise spreadsheet formulas so an actor or repository name cannot run in Excel.
    const escape = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? "'" : '')}${value.replace(/"/g, '""')}"`;
    const header = ['at', 'source', 'actor', 'action', 'detail', 'ref'].map(escape).join(',');
    return [header, ...rows.map((row) => [row.at, row.source, row.actor, row.action, row.detail, row.ref].map(escape).join(','))].join('\n');
}

function download(name: string, content: string, type: string): void {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
}

export function AuditSearchPanel({ isAdmin }: { isAdmin: boolean }) {
    const [term, setTerm] = useState('');
    const [source, setSource] = useState('all');
    const [since, setSince] = useState('all');
    const [includeEvents, setIncludeEvents] = useState(false);

    const settings = useQuery({ ...orpc.settings.audit.queryOptions({ input: { limit: 200 } }), enabled: isAdmin, refetchInterval: 60_000 });
    const platforms = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: isAdmin });
    const jobs = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100, query: term.trim() || undefined } }), enabled: isAdmin });
    const deliveries = useQueries({
        queries: (platforms.data?.platforms ?? []).map((platform) => ({
            ...orpc.codeHost.deliveries.queryOptions({ input: { platform: platform.id, limit: 100 } }),
            enabled: isAdmin,
        })),
    });
    const eventJobs = (jobs.data?.jobs ?? []).slice(0, 8);
    const events = useQueries({
        queries: eventJobs.map((job) => ({
            ...orpc.agentJobs.events.queryOptions({ input: { jobId: job.id, limit: 200, tail: true } }),
            enabled: isAdmin && includeEvents,
        })),
    });

    const entries = useMemo<Entry[]>(() => {
        const rows: Entry[] = [];
        for (const entry of settings.data?.entries ?? []) {
            const before = entry.old === null ? 'nothing' : JSON.stringify(entry.old);
            const after = entry.new === null ? 'nothing' : JSON.stringify(entry.new);
            rows.push({ id: `settings:${entry.id}`, at: entry.at, source: 'settings', actor: entry.actor, action: `${entry.label} changed`, detail: `${before} → ${after}`, ref: `${entry.key} @ ${entry.scope}` });
        }
        for (const job of jobs.data?.jobs ?? []) {
            rows.push({
                id: `job:${job.id}`,
                at: job.finishedAt ?? job.startedAt ?? job.createdAt,
                source: 'job',
                actor: job.triggerActor ?? 'system',
                action: `Job ${STATE_META[job.state]?.label ?? job.state}`,
                detail: `${job.sourceRef}${job.issueTitle ? ` · ${job.issueTitle}` : ''}${job.failureMessage ? ` · ${job.failureMessage}` : ''}`,
                ref: job.id,
            });
        }
        deliveries.forEach((query) => {
            for (const delivery of query.data?.deliveries ?? []) {
                rows.push({
                    id: `delivery:${delivery.deliveryId}`,
                    at: delivery.receivedAt,
                    source: 'delivery',
                    actor: delivery.sourcePlugin,
                    action: delivery.outcome ?? 'received',
                    detail: `${delivery.event}${delivery.repositoryFullName ? ` · ${delivery.repositoryFullName}` : ''}${delivery.reason ? ` · ${delivery.reason}` : ''}`,
                    ref: delivery.jobId ?? delivery.deliveryId,
                });
            }
        });
        if (includeEvents) {
            events.forEach((query, index) => {
                const job = eventJobs[index];
                for (const event of query.data?.events ?? []) {
                    rows.push({
                        id: `event:${job?.id}:${event.id}`,
                        at: event.createdAt,
                        source: 'event',
                        actor: 'agent',
                        action: event.type,
                        detail: event.message ?? '',
                        ref: `${job?.sourceRef ?? job?.id ?? ''} #${event.seq}`,
                    });
                }
            });
        }
        return rows;
    }, [settings.data, jobs.data, deliveries, events, includeEvents, eventJobs]);

    const needle = term.trim().toLowerCase();
    const filtered = useMemo(() => {
        const cutoff = since === 'all' ? null : Date.now() - (WINDOW_MS[since] ?? 0);
        return entries
            .filter((entry) => source === 'all' || entry.source === source)
            .filter((entry) => cutoff === null || new Date(entry.at).getTime() >= cutoff)
            .filter((entry) => !needle || [entry.actor, entry.action, entry.detail, entry.ref, entry.source].some((value) => value.toLowerCase().includes(needle)))
            .sort((left, right) => new Date(right.at).getTime() - new Date(left.at).getTime());
    }, [entries, source, since, needle]);

    if (!isAdmin) {
        return (
            <Card>
                <CardHeader>
                    <CardTitle>Audit search</CardTitle>
                    <CardDescription>Settings changes, jobs, webhook deliveries and job events.</CardDescription>
                </CardHeader>
                <CardContent><Notice tone="info">Audit records are administrators only.</Notice></CardContent>
            </Card>
        );
    }

    const loading = settings.isLoading || jobs.isLoading || platforms.isLoading || deliveries.some((query) => query.isLoading);

    return (
        <Card>
            <CardHeader>
                <CardTitle>Audit search</CardTitle>
                <CardDescription>
                    Searches the existing records the API exposes: settings changes, job summaries, webhook deliveries and (optionally) recent job events.
                    Job events are limited to the eight jobs in the current result, so widen the search if you do not find them.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_12rem_12rem]">
                    <div className="grid gap-1.5">
                        <label htmlFor="audit-term" className="text-sm font-medium">Search</label>
                        <div className="relative">
                            <SearchIcon className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                            <Input id="audit-term" className="pl-8" value={term} placeholder="actor, repository, reason, setting…" onChange={(event) => setTerm(event.target.value)} />
                        </div>
                    </div>
                    <SelectField label="Source" value={source} options={SOURCE_OPTIONS} onChange={(value) => setSource(value || 'all')} />
                    <SelectField label="Window" value={since} options={SINCE_OPTIONS} onChange={(value) => setSince(value || 'all')} />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                    <SwitchField
                        checked={includeEvents}
                        onChange={setIncludeEvents}
                        label="Include job events"
                        hint={`Fetch the last 200 events of the newest ${eventJobs.length} job${eventJobs.length === 1 ? '' : 's'} in the result.`}
                    />
                    <div className="flex flex-wrap gap-2">
                        <Button variant="outline" size="sm" disabled={!filtered.length} onClick={() => { download('governance-audit.json', JSON.stringify(filtered, null, 2), 'application/json'); toast.success('JSON exported'); }}>
                            <DownloadIcon /> JSON
                        </Button>
                        <Button variant="outline" size="sm" disabled={!filtered.length} onClick={() => { download('governance-audit.csv', csv(filtered), 'text/csv'); toast.success('CSV exported'); }}>
                            <DownloadIcon /> CSV
                        </Button>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <StatusBadge tone="plain">{filtered.length} row{filtered.length === 1 ? '' : 's'}</StatusBadge>
                    <span>{settings.data?.entries.length ?? 0} setting changes · {jobs.data?.jobs.length ?? 0} jobs · {deliveries.reduce((total, query) => total + (query.data?.deliveries.length ?? 0), 0)} deliveries</span>
                    {includeEvents ? <span>· {events.reduce((total, query) => total + (query.data?.events.length ?? 0), 0)} events</span> : null}
                </div>

                {loading ? <ListSkeleton rows={4} /> : null}
                {!filtered.length && !loading ? <Notice tone="info">Nothing matches those filters. Deliveries only appear for installed code-host platforms; job events only load when switched on.</Notice> : null}

                {filtered.length ? (
                    <div className="max-h-[32rem] overflow-auto rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="whitespace-nowrap">When</TableHead>
                                    <TableHead>Source</TableHead>
                                    <TableHead>Actor</TableHead>
                                    <TableHead>Action</TableHead>
                                    <TableHead>Detail</TableHead>
                                    <TableHead>Ref</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {filtered.slice(0, 500).map((entry) => (
                                    <TableRow key={entry.id}>
                                        <TableCell className="whitespace-nowrap text-xs" title={entry.at}>{relativeTime(entry.at)}</TableCell>
                                        <TableCell><StatusBadge tone="plain">{entry.source}</StatusBadge></TableCell>
                                        <TableCell className="text-xs">{entry.actor}</TableCell>
                                        <TableCell className="text-xs">{entry.action}</TableCell>
                                        <TableCell className="max-w-md text-xs text-muted-foreground">{entry.detail}</TableCell>
                                        <TableCell className="max-w-48 truncate font-mono text-[10px] text-muted-foreground" title={entry.ref}>{entry.ref}</TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                ) : null}
                {filtered.length > 500 ? <p className="text-xs text-muted-foreground">Showing the newest 500 rows; export to get all {filtered.length}.</p> : null}
            </CardContent>
        </Card>
    );
}
