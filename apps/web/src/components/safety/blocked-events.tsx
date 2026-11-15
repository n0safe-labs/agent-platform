import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { BanIcon, SearchIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, Field, SelectField, Stat, StatusBadge } from '@/components/app/kit';
import { blockedEvents, blockedRepositories } from '@/components/safety/blocked-filter';
import { relativeTime } from '@/lib/format';
import type { AuditFinding } from '@/lib/safety-console';

/** Blocked and refused events from an existing safety scan, filterable by repository and reason. */
export function BlockedEvents({ findings }: { findings: ReadonlyArray<AuditFinding> }) {
    const [repository, setRepository] = useState('');
    const [query, setQuery] = useState('');

    const repositories = useMemo(() => blockedRepositories(findings), [findings]);
    const rows = useMemo(() => blockedEvents(findings, { repository, query }), [findings, repository, query]);
    const denied = rows.filter((row) => row.categories.includes('denied') || /denied|refused/i.test(row.message)).length;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><BanIcon className="size-4" aria-hidden="true" />Blocked and refused</CardTitle>
                <CardDescription>
                    Straight from the scan above: events where the runtime blocked, denied, refused or rejected an action. The reason is the event&apos;s own
                    message; the age is how long ago it happened. Nothing is changed.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[16rem_minmax(0,1fr)]">
                    <SelectField
                        label="Repository"
                        value={repository}
                        options={repositories.map((name) => ({ value: name, label: name }))}
                        onChange={(value) => setRepository(value)}
                        clearLabel="All repositories"
                        placeholder="All repositories"
                        disabled={!repositories.length}
                    />
                    <Field label="Reason" hint="Matches the reason, the event type and the job title.">
                        <div className="flex items-center gap-2">
                            <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <Input value={query} placeholder="search the reason…" maxLength={120} onChange={(event) => setQuery(event.target.value)} aria-label="Search blocked events" />
                        </div>
                    </Field>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                    <Stat label="Blocked or refused" value={rows.length} tone={rows.length ? 'warn' : 'ok'} />
                    <Stat label="Denied or refused" value={denied} tone={denied ? 'err' : 'ok'} />
                    <Stat label="Repositories" value={repositories.length} />
                </div>

                {!rows.length ? (
                    <EmptyState icon={<BanIcon />} title={findings.length ? 'Nothing blocked in this filter' : 'No scanned events yet'}>
                        {findings.length ? 'Clear the reason or choose another repository.' : 'Run the scan above: this list only shows what the scanned jobs recorded.'}
                    </EmptyState>
                ) : (
                    <div className="overflow-x-auto">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Age</TableHead>
                                    <TableHead>Job</TableHead>
                                    <TableHead>Repository</TableHead>
                                    <TableHead>Reason</TableHead>
                                    <TableHead>Event</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {rows.map((row) => (
                                    <TableRow key={`${row.jobId}:${row.eventId}`}>
                                        <TableCell className="whitespace-nowrap text-muted-foreground" title={row.at}>{relativeTime(row.at)}</TableCell>
                                        <TableCell className="max-w-[16rem]">
                                            <Link to="/jobs/$jobId" params={{ jobId: row.jobId }} className="block truncate font-medium hover:underline">{row.jobTitle}</Link>
                                            <span className="block truncate text-xs text-muted-foreground">{row.jobState.toLowerCase()}</span>
                                        </TableCell>
                                        <TableCell className="max-w-[16rem] truncate text-muted-foreground" title={row.repositoryFullName}>{row.repositoryFullName}</TableCell>
                                        <TableCell className="max-w-[30rem] break-words">
                                            {row.message}
                                            {row.categories.length ? (
                                                <span className="mt-1 flex flex-wrap gap-1">
                                                    {row.categories.map((category) => (
                                                        <StatusBadge key={category} tone={category === 'denied' ? 'warn' : 'plain'}>{category}</StatusBadge>
                                                    ))}
                                                </span>
                                            ) : null}
                                        </TableCell>
                                        <TableCell className="font-mono text-xs text-muted-foreground">{row.type}</TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
