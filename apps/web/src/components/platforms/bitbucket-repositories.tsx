import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, ListSkeleton, Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';

/**
 * Repositories and branches the Bitbucket bot can see. Review jobs start from pull request webhooks (the core's trigger
 * policy decides); this view is how an operator confirms what a binding can point at.
 */
export function BitbucketRepositoriesCard({ enabled = true }: { enabled?: boolean }) {
    const [selected, setSelected] = useState<string | null>(null);
    const repositories = useQuery({ ...orpc.codeHost.repositories.queryOptions({ input: { platform: 'bitbucket' } }), enabled });
    const branches = useQuery({
        ...orpc.codeHost.branches.queryOptions({ input: { platform: 'bitbucket', repositoryFullName: selected ?? '' } }),
        enabled: enabled && Boolean(selected),
    });
    const rows = repositories.data?.repositories ?? [];
    return (
        <Card>
            <CardHeader>
                <CardTitle>Repositories</CardTitle>
                <CardDescription>Bind a work scope to one of these, or use a pull request event to start a review job.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                {repositories.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : rows.length ? (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Repository</TableHead>
                                <TableHead>Default branch</TableHead>
                                <TableHead />
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {rows.map((repo) => (
                                <TableRow key={repo.fullName}>
                                    <TableCell className="font-mono text-xs">{repo.fullName}{repo.private ? ' · private' : ''}</TableCell>
                                    <TableCell>{repo.defaultBranch ?? '—'}</TableCell>
                                    <TableCell className="text-right">
                                        <Button size="sm" variant="outline" onClick={() => setSelected(repo.fullName)}>Branches</Button>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                ) : (
                    <EmptyState title="No repositories">Connect Bitbucket (workspace, e-mail and app password) on the Platforms page, and add the bot account to the repositories.</EmptyState>
                )}
                {selected ? (
                    <div className="rounded-md border p-3 text-sm">
                        <div className="mb-2 font-medium">{selected}</div>
                        {branches.isLoading ? <ListSkeleton rows={1} /> : <div className="font-mono text-xs text-muted-foreground">{(branches.data?.branches ?? []).join(' · ') || 'No branches'}</div>}
                    </div>
                ) : null}
                {repositories.isError ? <Notice tone="warn" title="Could not list repositories">{repositories.error.message}</Notice> : null}
            </CardContent>
        </Card>
    );
}
