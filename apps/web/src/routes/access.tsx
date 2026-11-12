import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { KeyRoundIcon, UserCheckIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ConfirmDialog, CopyField, EmptyState, ListSkeleton, LoadingButton, Notice, PageHeader, SelectField, StatusBadge, UserAvatar, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';

export const Route = createFileRoute('/access')({
    head: () => ({ meta: [{ title: 'Access · Agent Platform' }] }),
    component: AccessPage,
});

type Role = 'admin' | 'viewer';
const ROLE_OPTIONS: Array<{ value: Role; label: string }> = [
    { value: 'viewer', label: 'Viewer (read-only)' },
    { value: 'admin', label: 'Administrator' },
];

function AccessPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isLoading } = useAuth();

    if (!mounted || isLoading) return <Skeleton className="h-48 w-full" />;
    if (!isAdmin) {
        return (
            <div>
                <PageHeader title="Access" />
                <Notice tone="warn" title="Administrators only">Ask an administrator if you need to manage who can sign in.</Notice>
            </div>
        );
    }
    return (
        <div>
            <PageHeader title="Access" description="Who can sign in to this dashboard, and what they can do. Nobody types a login: people ask, you approve." />
            <div className="grid gap-5">
                <Requests />
                <People />
                <Tokens />
            </div>
        </div>
    );
}

function Person({ login, name, avatarUrl, sub, badge }: { badge?: string; login: string; name?: string | null; avatarUrl?: string | null; sub?: string }) {
    const showName = name && name.toLowerCase() !== login.toLowerCase();
    return (
        <div className="flex items-center gap-3">
            <UserAvatar name={login} src={avatarUrl} />
            <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 font-medium">{login}{badge ? <Badge variant="secondary">{badge}</Badge> : null}{showName && sub ? <span className="font-normal text-muted-foreground"> · {name}</span> : null}</div>
                {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : showName ? <div className="text-xs text-muted-foreground">{name}</div> : null}
            </div>
        </div>
    );
}

/** Platform names by id, and the ones people can sign in with (accounts are per platform). */
function usePlatformNames() {
    const platforms = useQuery(orpc.codeHost.platforms.queryOptions({ input: {} })).data?.platforms ?? [];
    return { names: new Map(platforms.map((entry) => [entry.id, entry.name])), signIn: platforms.filter((entry) => entry.enabled && entry.canSignIn) };
}

function Requests() {
    const { names } = usePlatformNames();
    const queryClient = useQueryClient();
    const requests = useQuery({ ...orpc.auth.requestsList.queryOptions({ input: {} }), refetchInterval: 15_000 });
    const [roles, setRoles] = useState<Record<string, Role>>({});
    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: orpc.auth.requestsList.queryKey({ input: {} }) });
        void queryClient.invalidateQueries({ queryKey: orpc.auth.usersList.queryKey({ input: {} }) });
    };
    const approve = useMutation(orpc.auth.requestsApprove.mutationOptions({ onSuccess: (r) => { toast.success(`${r.user.login} can now sign in`); refresh(); }, onError: (e) => toast.error(e.message) }));
    const dismiss = useMutation(orpc.auth.requestsDismiss.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }));
    const list = requests.data?.requests ?? [];

    return (
        <Card>
            <CardHeader>
                <CardTitle>Waiting for approval</CardTitle>
                <CardDescription>People who tried to sign in and were turned away.</CardDescription>
            </CardHeader>
            <CardContent>
                {requests.isLoading ? (
                    <ListSkeleton rows={1} />
                ) : !list.length ? (
                    <EmptyState icon={<UserCheckIcon />} title="Nobody is waiting">Ask a teammate to open the dashboard and sign in. Their request will appear here.</EmptyState>
                ) : (
                    <div className="divide-y">
                        {list.map((request) => (
                            <div key={request.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                                <Person
                                    badge={names.get(request.platform) ?? request.platform}
                                    login={request.login}
                                    name={request.name}
                                    avatarUrl={request.avatarUrl}
                                    sub={`Tried ${request.attempts} time${request.attempts === 1 ? '' : 's'} · last ${relativeTime(request.lastRequestedAt)}`}
                                />
                                <div className="flex flex-wrap items-center gap-2">
                                    <SelectField small className="w-52" value={roles[request.id] ?? 'viewer'} options={ROLE_OPTIONS} onChange={(role) => role && setRoles({ ...roles, [request.id]: role })} />
                                    <LoadingButton size="sm" loading={approve.isPending && approve.variables?.id === request.id} onClick={() => approve.mutate({ id: request.id, role: roles[request.id] ?? 'viewer' })}>Approve</LoadingButton>
                                    <Button size="sm" variant="ghost" disabled={dismiss.isPending && dismiss.variables?.id === request.id} onClick={() => dismiss.mutate({ id: request.id })}>Dismiss</Button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

function People() {
    const queryClient = useQueryClient();
    const { names, signIn } = usePlatformNames();
    const users = useQuery(orpc.auth.usersList.queryOptions({ input: {} }));
    const [open, setOpen] = useState(false);
    const [platform, setPlatform] = useState('');
    const [pick, setPick] = useState<number | ''>('');
    const [role, setRole] = useState<Role>('viewer');
    // Only one choice: no need to ask.
    const chosen = platform || (signIn.length === 1 ? signIn[0]!.id : '');
    const candidates = useQuery({ ...orpc.codeHost.people.queryOptions({ input: { platform: chosen } }), enabled: open && Boolean(chosen) });
    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: orpc.auth.usersList.queryKey({ input: {} }) });
    };
    const onError = (e: Error) => toast.error(e.message);
    const add = useMutation(orpc.auth.usersAdd.mutationOptions({ onSuccess: (r) => { toast.success(`${r.user.login} added`); setPick(''); setOpen(false); refresh(); }, onError }));
    const setRoleMutation = useMutation(orpc.auth.usersSetRole.mutationOptions({ onSuccess: refresh, onError }));
    const setDisabled = useMutation(orpc.auth.usersSetDisabled.mutationOptions({ onSuccess: refresh, onError }));
    const remove = useMutation(orpc.auth.usersRemove.mutationOptions({ onSuccess: refresh, onError }));

    const existing = new Set((users.data?.users ?? []).map((user) => `${user.platform}:${user.githubId}`));
    // Dashboard users are accounts with numeric ids on the chosen platform.
    const addable = (candidates.data?.people ?? []).filter((person): person is typeof person & { id: number } => typeof person.id === 'number' && !existing.has(`${chosen}:${person.id}`));

    return (
        <Card>
            <CardHeader>
                <CardTitle>People with access</CardTitle>
                <CardDescription>{users.data?.users.length ?? 0} allowed</CardDescription>
                <CardAction>
                    <Button disabled={!signIn.length} title={signIn.length ? undefined : 'No enabled platform can sign people in yet'} onClick={() => setOpen(true)}>Add a person</Button>
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-4">
                {users.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : (
                    <div className="overflow-x-auto rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Person</TableHead>
                                    <TableHead>Role</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead>Last sign-in</TableHead>
                                    <TableHead />
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {(users.data?.users ?? []).map((user) => (
                                    <TableRow key={user.id}>
                                        <TableCell><Person badge={names.get(user.platform) ?? user.platform} login={user.login} name={user.name} avatarUrl={user.avatarUrl} /></TableCell>
                                        <TableCell className="w-52">
                                            <SelectField small value={user.role} options={ROLE_OPTIONS} onChange={(value) => value && setRoleMutation.mutate({ id: user.id, role: value })} />
                                        </TableCell>
                                        <TableCell>{user.disabled ? <StatusBadge tone="err">Disabled</StatusBadge> : user.githubId === null ? <StatusBadge tone="warn">Waiting for first sign-in</StatusBadge> : <StatusBadge tone="ok">Active</StatusBadge>}</TableCell>
                                        <TableCell className="whitespace-nowrap text-muted-foreground">{relativeTime(user.lastLoginAt)}</TableCell>
                                        <TableCell className="whitespace-nowrap text-right">
                                            <div className="flex justify-end gap-2">
                                                <Button size="sm" variant="outline" onClick={() => setDisabled.mutate({ id: user.id, disabled: !user.disabled })}>{user.disabled ? 'Enable' : 'Disable'}</Button>
                                                <ConfirmDialog
                                                    destructive
                                                    title={`Remove ${user.login}?`}
                                                    description="They will be signed out immediately and will have to ask for access again. You can add them again later from this page."
                                                    confirmLabel="Remove"
                                                    onConfirm={() => remove.mutate({ id: user.id })}
                                                >
                                                    <Button size="sm" variant="outline" className="text-destructive hover:text-destructive">Remove</Button>
                                                </ConfirmDialog>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </CardContent>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Add a person</DialogTitle>
                        <DialogDescription>Accounts belong to a platform: the same name on another platform is a different person, so pick the platform they sign in with first.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <SelectField label="Sign in with" value={chosen} placeholder="Choose a platform…" options={signIn.map((entry) => ({ value: entry.id, label: entry.name }))} onChange={(value) => { setPlatform(value); setPick(''); }} />
                        <SelectField
                            label="Person"
                            value={pick}
                            placeholder={!chosen ? 'Choose a platform first' : candidates.isLoading ? 'Loading collaborators…' : addable.length ? 'Choose a collaborator…' : 'Everyone you share repositories with already has access'}
                            disabled={!addable.length}
                            options={addable.map((person) => ({ value: person.id, label: person.login }))}
                            onChange={(value) => setPick(value === '' ? '' : Number(value))}
                        />
                        <SelectField label="Role" value={role} options={ROLE_OPTIONS} onChange={(value) => value && setRole(value)} />
                    </div>
                    <DialogFooter>
                        <LoadingButton disabled={pick === '' || !chosen} loading={add.isPending} onClick={() => pick !== '' && add.mutate({ githubId: pick, role, platform: chosen })}>Add</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
    );
}

const EXPIRY: Array<{ value: number; label: string }> = [
    { value: 7, label: '7 days' },
    { value: 30, label: '30 days' },
    { value: 90, label: '90 days' },
    { value: 365, label: '1 year' },
];

function Tokens() {
    const queryClient = useQueryClient();
    const tokens = useQuery(orpc.auth.tokensList.queryOptions({ input: {} }));
    const [role, setRole] = useState<Role>('viewer');
    const [days, setDays] = useState(30);
    const [revealed, setRevealed] = useState<string | null>(null);
    const refresh = () => void queryClient.invalidateQueries({ queryKey: orpc.auth.tokensList.queryKey({ input: {} }) });
    const create = useMutation(orpc.auth.tokensCreate.mutationOptions({ onSuccess: (r) => { setRevealed(r.token); refresh(); }, onError: (e) => toast.error(e.message) }));
    const revoke = useMutation(orpc.auth.tokensRevoke.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }));
    const list = tokens.data?.tokens ?? [];

    return (
        <Card>
            <CardHeader>
                <CardTitle>API tokens</CardTitle>
                <CardDescription>For scripts and CI. Sent as an <code>Authorization: Bearer</code> header. Stored hashed; shown once.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="flex flex-wrap items-end gap-3">
                    <SelectField className="w-52" label="Access" value={role} options={ROLE_OPTIONS} onChange={(value) => value && setRole(value)} />
                    <SelectField className="w-40" label="Expires in" value={days} options={EXPIRY} onChange={(value) => value !== '' && setDays(value)} />
                    <LoadingButton loading={create.isPending} onClick={() => create.mutate({ role, expiresInDays: days })}>Create token</LoadingButton>
                </div>
                {tokens.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : tokens.isError ? (
                    <Notice tone="err" title="Could not load API tokens">
                        {tokens.error.message} <Button size="sm" variant="outline" onClick={() => void tokens.refetch()}>Retry</Button>
                    </Notice>
                ) : !list.length ? (
                    <EmptyState icon={<KeyRoundIcon />} title="No API tokens yet">Create one above to call the API from a script or CI.</EmptyState>
                ) : (
                    <div className="overflow-x-auto rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Token</TableHead>
                                    <TableHead>Access</TableHead>
                                    <TableHead>Last used</TableHead>
                                    <TableHead>Expires</TableHead>
                                    <TableHead />
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {list.map((token) => (
                                    <TableRow key={token.id} className={token.revokedAt ? 'opacity-50' : undefined}>
                                        <TableCell>
                                            <div className="font-medium">{token.name}</div>
                                            <div className="text-xs text-muted-foreground"><code>{token.prefix}…</code> · created by {token.createdBy ?? 'unknown'} {relativeTime(token.createdAt)}</div>
                                        </TableCell>
                                        <TableCell>{token.role === 'admin' ? <Badge variant="outline" className="border-transparent bg-warning/15 text-warning">Administrator</Badge> : <Badge variant="secondary">Read-only</Badge>}</TableCell>
                                        <TableCell className="whitespace-nowrap">{token.lastUsedAt ? relativeTime(token.lastUsedAt) : 'never'}</TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            {token.revokedAt ? <StatusBadge tone="err">Revoked</StatusBadge> : token.expiresAt ? new Date(token.expiresAt) < new Date() ? <StatusBadge tone="warn">Expired {new Date(token.expiresAt).toLocaleDateString()}</StatusBadge> : new Date(token.expiresAt).toLocaleDateString() : 'never'}
                                        </TableCell>
                                        <TableCell className="text-right">
                                            {token.revokedAt ? null : (
                                                <ConfirmDialog destructive title="Revoke this token?" description="It stops working immediately." confirmLabel="Revoke" onConfirm={() => revoke.mutate({ id: token.id })}>
                                                    <Button size="sm" variant="outline" className="text-destructive hover:text-destructive">Revoke</Button>
                                                </ConfirmDialog>
                                            )}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </CardContent>
            <Dialog open={revealed !== null} onOpenChange={(open) => !open && setRevealed(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Copy your token now</DialogTitle>
                        <DialogDescription>It will not be shown again.</DialogDescription>
                    </DialogHeader>
                    {revealed ? <CopyField value={revealed} /> : null}
                    <DialogFooter>
                        <Button onClick={() => setRevealed(null)}>I have copied it</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
    );
}
