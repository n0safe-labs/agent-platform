import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CableIcon, CheckCircle2Icon, CircleSlashIcon, PencilIcon, PlusIcon, Trash2Icon, ZapIcon } from 'lucide-react';
import { createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ConfirmDialog, EmptyState, ListSkeleton, LoadingButton, Notice, PageHeader, StatusBadge, SwitchField, TextField, toast } from '@/components/app/kit';
import { orpc, invalidateRouters } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';

export const Route = createFileRoute('/mcp')({
    head: () => ({ meta: [{ title: 'MCP servers · Agent Platform' }] }),
    component: McpPage,
});

type Server = InferContractRouterOutputs<AppContract>['mcp']['list']['servers'][number];
type TestResult = { ok: boolean; tools: string[]; error: string | null };

function McpPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const enabled = mounted && isAdmin;
    const list = useQuery({ ...orpc.mcp.list.queryOptions({ input: {} }), enabled });
    const health = useQuery({ ...orpc.agentJobs.runtimeHealth.queryOptions({ input: {} }), enabled: mounted });
    const [editing, setEditing] = useState<Server | 'new' | null>(null);
    const [testing, setTesting] = useState<Record<string, boolean>>({});
    const [results, setResults] = useState<Record<string, TestResult>>({});

    const refresh = () => void invalidateRouters(queryClient, 'mcp');
    const test = useMutation(
        orpc.mcp.test.mutationOptions({
            onError: (error, variables) => { setTesting((state) => ({ ...state, [variables.id]: false })); toast.error(error.message); },
        }),
    );
    const remove = useMutation(orpc.mcp.remove.mutationOptions({ onSuccess: () => { toast.success('MCP server removed'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const save = useMutation(orpc.mcp.save.mutationOptions({ onSuccess: refresh, onError: (error) => toast.error(error.message) }));

    if (mounted && !isAdmin) return <Notice tone="warn" title="Administrators only">MCP servers are configured by administrators.</Notice>;

    const servers = list.data?.servers ?? [];
    const runtime = health.data;

    return (
        <div>
            <PageHeader
                title="MCP servers"
                description="Context and tools from Model Context Protocol servers, offered to the agent at job start. Enable one and its tools appear in every native-agent session; nothing else changes."
                actions={<Button disabled={!isAdmin} onClick={() => setEditing('new')}><PlusIcon /> Add server</Button>}
            />

            <div className="grid gap-5">
                {runtime ? (
                    <Card>
                        <CardHeader>
                            <CardTitle>Runtime</CardTitle>
                            <CardDescription>What will run the jobs and which providers the worker advertises.</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <StatusBadge tone={runtime.workerRuntime.ok ? 'ok' : 'err'}>{runtime.workerRuntime.ok ? `Worker: ${runtime.workerRuntime.name}` : `Worker down: ${runtime.workerRuntime.name}`}</StatusBadge>
                                <Badge variant="outline">AHP {runtime.ahpProtocolVersion}</Badge>
                                {runtime.providers.map((provider) => (
                                    <Badge key={provider.id} variant={provider.available ? 'secondary' : 'outline'} className={provider.available ? undefined : 'text-muted-foreground'}>{provider.name}</Badge>
                                ))}
                            </div>
                            {!runtime.workerRuntime.ok && runtime.workerRuntime.detail ? <p className="text-sm text-muted-foreground">{runtime.workerRuntime.detail}</p> : null}
                        </CardContent>
                    </Card>
                ) : null}

                <Card>
                    <CardHeader>
                        <CardTitle>Servers</CardTitle>
                        {servers.length ? <CardDescription>{servers.length} configured, {servers.filter((server) => server.enabled).length} enabled</CardDescription> : null}
                        <CardAction><Button size="sm" variant="outline" onClick={refresh}>Refresh</Button></CardAction>
                    </CardHeader>
                    <CardContent>
                        {!mounted || list.isLoading ? (
                            <ListSkeleton rows={2} />
                        ) : list.isError ? (
                            <Notice tone="err" title="Could not load MCP servers">{list.error.message} <Button size="sm" variant="outline" onClick={() => void list.refetch()}>Retry</Button></Notice>
                        ) : !servers.length ? (
                            <EmptyState icon={<CableIcon />} title="No MCP server yet" action={<Button onClick={() => setEditing('new')}>Add the first server</Button>}>
                                Connect an MCP server (HTTP) to give the agent extra context or tools: a documentation index, a ticket system, a database, anything that speaks MCP.
                            </EmptyState>
                        ) : (
                            <div className="overflow-x-auto rounded-lg border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Name</TableHead>
                                            <TableHead>Address</TableHead>
                                            <TableHead>Token</TableHead>
                                            <TableHead>Enabled</TableHead>
                                            <TableHead>Updated</TableHead>
                                            <TableHead />
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {servers.map((server) => {
                                            const result = results[server.id];
                                            return (
                                                <TableRow key={server.id}>
                                                    <TableCell className="font-medium">{server.name}</TableCell>
                                                    <TableCell className="whitespace-normal">
                                                        <code className="break-all text-xs">{server.url}</code>
                                                        {result ? <div className={`text-xs ${result.ok ? 'text-muted-foreground' : 'text-destructive'}`}>{result.ok ? `${result.tools.length} tool${result.tools.length === 1 ? '' : 's'}: ${result.tools.slice(0, 6).join(', ')}${result.tools.length > 6 ? ', …' : ''}` : result.error}</div> : null}
                                                    </TableCell>
                                                    <TableCell>{server.tokenSet ? <StatusBadge tone="ok">Set</StatusBadge> : <Badge variant="outline">None</Badge>}</TableCell>
                                                    <TableCell>
                                                        <SwitchField
                                                            checked={server.enabled}
                                                            disabled={!isAdmin}
                                                            title={`${server.enabled ? 'Disable' : 'Enable'} ${server.name}`}
                                                            onChange={(value) => save.mutate({ id: server.id, name: server.name, url: server.url, enabled: value })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="whitespace-nowrap text-muted-foreground">{relativeTime(server.updatedAt)}</TableCell>
                                                    <TableCell>
                                                        <div className="flex justify-end gap-1.5">
                                                            <LoadingButton
                                                                size="sm"
                                                                variant="ghost"
                                                                loading={testing[server.id]}
                                                                onClick={() => {
                                                                    setTesting((state) => ({ ...state, [server.id]: true }));
                                                                    test.mutate({ id: server.id }, { onSuccess: (value) => setResults((state) => ({ ...state, [server.id]: value })), onSettled: () => setTesting((state) => ({ ...state, [server.id]: false })) });
                                                                }}
                                                            >
                                                                {testing[server.id] ? null : <ZapIcon />} Test
                                                            </LoadingButton>
                                                            <Button size="icon-sm" variant="ghost" aria-label={`Edit ${server.name}`} onClick={() => setEditing(server)}><PencilIcon /></Button>
                                                            <ConfirmDialog
                                                                destructive
                                                                title={`Remove ${server.name}?`}
                                                                description="New jobs stop using it. The stored token is deleted with it. Running jobs keep the tools they started with."
                                                                confirmLabel="Remove server"
                                                                onConfirm={() => remove.mutate({ id: server.id })}
                                                            >
                                                                <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" aria-label={`Remove ${server.name}`}><Trash2Icon /></Button>
                                                            </ConfirmDialog>
                                                        </div>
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

                <Card>
                    <CardHeader>
                        <CardTitle>How it works</CardTitle>
                        <CardDescription>The plugin-like part: MCP is a protocol, so anything that speaks it plugs in without platform code.</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3 text-sm">
                        <p className="text-muted-foreground">
                            At job start the native agent (<code>9router</code>, OpenAI-compatible providers) connects to each enabled server,
                            lists its tools and offers them to the model next to the built-in file and shell tools. Tool results come back as normal
                            observed output, so the full session shows every call, its input and its output.
                        </p>
                        <ul className="grid gap-2">
                            <li className="flex gap-2"><CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" /> <span>JSON-RPC over HTTP; plain JSON or <code>text/event-stream</code> responses are accepted.</span></li>
                            <li className="flex gap-2"><CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" /> <span>Tokens are stored encrypted and sent as <code>Authorization: Bearer …</code>; they never appear in the session.</span></li>
                            <li className="flex gap-2"><CircleSlashIcon className="mt-0.5 size-3.5 shrink-0 text-warning" /> <span>Servers must be reachable from <strong>worker containers</strong>: a server on this machine is <code>http://host.docker.internal:PORT</code> and must listen on <code>0.0.0.0</code>.</span></li>
                            <li className="flex gap-2"><CircleSlashIcon className="mt-0.5 size-3.5 shrink-0 text-warning" /> <span>A server that cannot start is skipped for that job; the run continues with the local tools.</span></li>
                        </ul>
                    </CardContent>
                </Card>
            </div>

            {editing ? (
                <ServerDialog
                    server={editing === 'new' ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); refresh(); }}
                />
            ) : null}
        </div>
    );
}

function ServerDialog({ server, onClose, onSaved }: { server: Server | null; onClose: () => void; onSaved: () => void }) {
    const [name, setName] = useState(server?.name ?? '');
    const [url, setUrl] = useState(server?.url ?? '');
    const [token, setToken] = useState('');
    const [enabled, setEnabled] = useState(server?.enabled ?? true);
    const save = useMutation(orpc.mcp.save.mutationOptions({ onSuccess: () => { toast.success(server ? 'MCP server saved' : 'MCP server added'); onSaved(); }, onError: (error) => toast.error(error.message) }));
    const valid = /^[a-zA-Z0-9_-]{2,40}$/.test(name.trim()) && /^https?:\/\//.test(url.trim());

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <form
                    className="grid gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (valid) save.mutate({ ...(server ? { id: server.id } : {}), name: name.trim(), url: url.trim(), enabled, ...(token ? { token } : {}) });
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>{server ? `Edit ${server.name}` : 'Add an MCP server'}</DialogTitle>
                        <DialogDescription>{server ? 'Leave the token empty to keep the stored one.' : 'HTTP MCP servers only. Stdio servers are not reachable from a throwaway worker.'}</DialogDescription>
                    </DialogHeader>
                    <TextField label="Name" value={name} maxLength={40} placeholder="docs" onChange={setName} hint={<>Lowercase letters, digits, <code>-</code> or <code>_</code>; it prefixes tool names (<code>mcp__docs__…</code>).</>} />
                    <TextField label="Address" type="url" value={url} placeholder="http://host.docker.internal:3001/mcp" onChange={setUrl} hint={<>The worker container must reach it. Use <code>host.docker.internal</code> for a server on this machine, bound to <code>0.0.0.0</code>.</>} />
                    <TextField
                        label={<>Token <span className="font-normal text-muted-foreground">· {server?.tokenSet ? 'stored, leave empty to keep' : 'optional'}</span></>}
                        type="password"
                        autoComplete="new-password"
                        value={token}
                        placeholder={server?.tokenSet ? 'Stored' : 'Bearer token'}
                        onChange={setToken}
                    />
                    <SwitchField checked={enabled} onChange={setEnabled} label="Enabled" hint="Off keeps the configuration but does not offer its tools to jobs." />
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
                        <LoadingButton type="submit" disabled={!valid} loading={save.isPending}>{server ? 'Save' : 'Add server'}</LoadingButton>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
