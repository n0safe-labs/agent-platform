import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, ListSkeleton, Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';

/** Teams the connected Linear account can see, and the reminder that a team needs a code binding to start jobs. */
export function LinearTeamsCard({ enabled = true }: { enabled?: boolean }) {
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled });
    const teams = (scopes.data?.scopes ?? []).filter((scope) => scope.platform === 'linear');
    return (
        <Card>
            <CardHeader>
                <CardTitle>Linear teams</CardTitle>
                <CardDescription>Issues on these teams can ask for work. Bind a team to a repository (Bindings) so the agent knows where the code lives.</CardDescription>
            </CardHeader>
            <CardContent>
                {scopes.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : teams.length ? (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Team</TableHead>
                                <TableHead>Scope</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {teams.map((team) => (
                                <TableRow key={team.id}>
                                    <TableCell>{team.label}</TableCell>
                                    <TableCell className="font-mono text-xs">{team.id}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                ) : (
                    <EmptyState title="No Linear teams yet">Connect Linear (a personal API key and a webhook secret) on the Platforms page.</EmptyState>
                )}
                {scopes.isError ? <Notice tone="warn" title="Could not list teams">{scopes.error.message}</Notice> : null}
            </CardContent>
        </Card>
    );
}
