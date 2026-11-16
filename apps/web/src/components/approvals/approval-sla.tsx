import { useQuery } from '@tanstack/react-query';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, ListSkeleton, Notice, StatusBadge } from '@/components/app/kit';
import { client, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const tone = (state: string): 'err' | 'warn' | 'plain' | 'ok' => (state === 'breached' ? 'err' : state === 'due-soon' ? 'warn' : state === 'decided' ? 'plain' : 'ok');

/** Pending requests aged against the deployment's approval SLA. Administrators can download the audit CSV. */
export function ApprovalSlaPanel() {
    const { isAdmin } = useAuth();
    const sla = useQuery(orpc.capabilities.sla.queryOptions({ input: { limit: 100 } }));
    const report = sla.data;

    const download = async () => {
        const exported = await client.capabilities.exportSla({});
        const url = URL.createObjectURL(new Blob([exported.csv], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = exported.filename;
        link.click();
        URL.revokeObjectURL(url);
    };

    if (sla.isLoading) return <ListSkeleton />;
    if (!report) return <EmptyState title="No approval data">The approval queue could not be read.</EmptyState>;

    return (
        <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">
                    Due after {report.policy.dueMinutes} minutes, escalated after {report.policy.escalateMinutes}
                    {report.policy.escalationTarget ? ` to ${report.policy.escalationTarget}` : ''}.
                </p>
                {isAdmin ? <Button size="sm" variant="outline" onClick={() => void download()}>Export CSV</Button> : null}
            </div>
            {report.escalated.length ? (
                <Notice tone="warn" title={`${report.escalated.length} request${report.escalated.length === 1 ? '' : 's'} escalated`}>
                    <ul className="list-disc pl-5 text-sm">
                        {report.escalated.map((entry) => <li key={entry.id}>{entry.kind} in {entry.scope}: {entry.reason}</li>)}
                    </ul>
                </Notice>
            ) : null}
            {!report.entries.length ? (
                <EmptyState title="Nothing waiting">No capability request has been made yet.</EmptyState>
            ) : (
                <div className="rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Request</TableHead>
                                <TableHead>Scope</TableHead>
                                <TableHead>Age</TableHead>
                                <TableHead>SLA</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {report.entries.map((entry) => (
                                <TableRow key={entry.id}>
                                    <TableCell>
                                        <div className="font-medium">{entry.kind}</div>
                                        <div className="text-xs text-muted-foreground">{entry.jobTitle ?? entry.jobId ?? 'project-wide'}</div>
                                    </TableCell>
                                    <TableCell className="text-sm text-muted-foreground">{entry.scope}</TableCell>
                                    <TableCell className="text-sm">{entry.ageMinutes} min</TableCell>
                                    <TableCell>
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <StatusBadge tone={tone(entry.state)}>{entry.state}</StatusBadge>
                                            {entry.escalated ? <StatusBadge tone="err">escalated</StatusBadge> : null}
                                            <span className="text-xs text-muted-foreground">{entry.reason}</span>
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            )}
        </div>
    );
}
