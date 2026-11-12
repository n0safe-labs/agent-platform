import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { LinkIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ConfirmDialog, EmptyState, ListSkeleton, Notice, PageHeader, SwitchField, toast } from '@/components/app/kit';
import { LinkEditor } from '@/components/links/link-editor';
import { ReachCard } from '@/components/links/reach-card';
import { CapabilityBadges, type PlatformLink } from '@/components/links/shared';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

export const Route = createFileRoute('/links')({
    head: () => ({ meta: [{ title: 'Links · Agent Platform' }] }),
    component: LinksPage,
});

const conditions = (link: PlatformLink) =>
    [link.roles.length && `roles: ${link.roles.join(', ')}`, link.kinds.length && `kinds: ${link.kinds.join(', ')}`, link.labels.length && `labels: ${link.labels.join(', ')}`].filter(Boolean).join(' · ') || 'Always';

function LinksPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<PlatformLink | 'new' | null>(null);
    const ready = mounted && isMember;
    const links = useQuery({ ...orpc.links.list.queryOptions({ input: {} }), enabled: ready });
    const platforms = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: ready });
    const nameOf = (id: string) => platforms.data?.platforms.find((platform) => platform.id === id)?.name ?? id;

    const refresh = () => void invalidateRouters(queryClient, 'links', 'projects');
    const onError = (error: Error) => toast.error(error.message);
    const update = useMutation(orpc.links.update.mutationOptions({ onSuccess: refresh, onError }));
    const remove = useMutation(orpc.links.remove.mutationOptions({ onSuccess: () => { toast.success('Link deleted'); refresh(); }, onError }));

    const list = links.data?.links ?? [];
    const addButton = (label: string) => <Button onClick={() => setEditing('new')}><PlusIcon />{label}</Button>;

    return (
        <div>
            <PageHeader
                title="Links"
                description="A link lets work from one platform use things on another, under rules. Without a link, an agent can only use its own project and the repositories listed there; anything else is a request an administrator must approve."
                actions={isAdmin ? addButton('Add a link') : undefined}
            />
            <div className="grid gap-6">
                <Card>
                    <CardHeader>
                        <CardTitle>Links</CardTitle>
                        {list.length ? <CardDescription>{list.length} {list.length === 1 ? 'link' : 'links'}, in the order they are evaluated</CardDescription> : null}
                    </CardHeader>
                    <CardContent>
                        {!mounted || links.isLoading ? (
                            <ListSkeleton rows={2} />
                        ) : links.isError ? (
                            <Notice tone="err" title="Could not load the links">{links.error.message} <Button size="sm" variant="outline" onClick={() => void links.refetch()}>Retry</Button></Notice>
                        ) : !list.length ? (
                            <EmptyState icon={<LinkIcon />} title="No links yet" action={isAdmin ? addButton('Add the first link') : undefined}>
                                Example: Jira project PROJ may read and write code in GitLab group acme/*, and create sub-issues in itself.
                            </EmptyState>
                        ) : (
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="w-9">#</TableHead>
                                        <TableHead>Name</TableHead>
                                        <TableHead>From</TableHead>
                                        <TableHead>To</TableHead>
                                        <TableHead>Allows</TableHead>
                                        <TableHead>Only when</TableHead>
                                        <TableHead>On</TableHead>
                                        <TableHead className="w-0"><span className="sr-only">Actions</span></TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {list.map((link, index) => (
                                        <TableRow key={link.id} className={cn(!link.enabled && 'opacity-60')}>
                                            <TableCell className="text-muted-foreground">{index + 1}</TableCell>
                                            <TableCell className="font-medium">{link.name || 'Untitled link'}</TableCell>
                                            <TableCell>
                                                <Badge variant="outline">{link.sourcePlugin ? nameOf(link.sourcePlugin) : 'Any platform'}</Badge>
                                                <div className="mt-1 text-xs text-muted-foreground">{link.sourcePattern || 'any project'}</div>
                                            </TableCell>
                                            <TableCell>
                                                <Badge variant="outline">{nameOf(link.targetPlugin)}</Badge>
                                                <div className="mt-1 text-xs text-muted-foreground">{link.targetPattern}</div>
                                            </TableCell>
                                            <TableCell className="min-w-40 whitespace-normal"><CapabilityBadges value={link.capabilities} /></TableCell>
                                            <TableCell className="max-w-48 whitespace-normal text-xs text-muted-foreground">{conditions(link)}</TableCell>
                                            <TableCell>
                                                <SwitchField
                                                    checked={link.enabled}
                                                    disabled={!isAdmin || update.isPending}
                                                    title={`Enabled: ${link.name || link.targetPattern}`}
                                                    onChange={(enabled) => { const { id, position: _p, updatedAt: _u, ...body } = link; update.mutate({ id, ...body, kinds: body.kinds as Array<'issue' | 'pull_request'>, enabled }); }}
                                                />
                                            </TableCell>
                                            <TableCell>
                                                {isAdmin ? (
                                                    <DropdownMenu>
                                                        <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Link actions"><MoreHorizontalIcon /></Button></DropdownMenuTrigger>
                                                        <DropdownMenuContent align="end">
                                                            <DropdownMenuItem onSelect={() => setEditing(link)}><PencilIcon />Edit</DropdownMenuItem>
                                                            <ConfirmDialog
                                                                title={`Delete “${link.name || link.targetPattern}”?`}
                                                                description="Projects lose what this link gave them from the next job on. Their own repositories are not affected."
                                                                confirmLabel="Delete link"
                                                                destructive
                                                                onConfirm={() => remove.mutate({ id: link.id })}
                                                            >
                                                                <DropdownMenuItem variant="destructive" onSelect={(event) => event.preventDefault()}><Trash2Icon />Delete</DropdownMenuItem>
                                                            </ConfirmDialog>
                                                        </DropdownMenuContent>
                                                    </DropdownMenu>
                                                ) : null}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </CardContent>
                </Card>

                {ready ? <ReachCard /> : null}
            </div>

            {editing ? <LinkEditor link={editing === 'new' ? null : editing} platforms={platforms.data?.platforms ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} /> : null}
        </div>
    );
}
