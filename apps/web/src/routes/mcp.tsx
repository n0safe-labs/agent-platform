import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { CableIcon, CheckCircle2Icon, CircleSlashIcon, DownloadIcon, PlusIcon, UploadIcon, ZapIcon } from 'lucide-react';
import { createFileRoute } from '@tanstack/react-router';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { ConfigImportDialog } from '@/components/mcp/config-import';
import { exportMcpConfig } from '@/components/mcp/config-transfer';
import { SchemaEditorDialog } from '@/components/mcp/schema-editor';
import { ServerCard, type McpServer } from '@/components/mcp/server-card';
import { useConnectionTest } from '@/components/mcp/use-connection-test';
import { EmptyState, ListSkeleton, LoadingButton, Notice, PageHeader, StatusBadge, SwitchField, TextField, toast } from '@/components/app/kit';
import { client, invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { MCP_SCHEMA_KIND, MCP_SCHEMA_SCOPE, parseInputSchema, type McpInputSchema } from '@/lib/mcp-schema';
import { downloadText } from '@/lib/studio';

export const Route = createFileRoute('/mcp')({
    head: () => ({ meta: [{ title: 'MCP servers · Agent Platform' }] }),
    component: McpPage,
});

const EMPTY_SCHEMA: McpInputSchema = { inputs: [] };

/** A renamed server keeps its input schema: copy it to the new key, then drop the old one. */
async function moveSchema(from: string, to: string, queryClient: QueryClient): Promise<void> {
    try {
        const { document } = await client.documents.get({ kind: MCP_SCHEMA_KIND, scope: MCP_SCHEMA_SCOPE, key: from });
        await client.documents.put({ kind: MCP_SCHEMA_KIND, scope: MCP_SCHEMA_SCOPE, key: to, data: document.data });
        await client.documents.remove({ kind: MCP_SCHEMA_KIND, scope: MCP_SCHEMA_SCOPE, key: from });
        void invalidateRouters(queryClient, 'documents');
    } catch {
        // No schema under the old name: nothing to move.
    }
}

/** Also drops the schema document of a removed server, so a later server with the same name starts clean. */
async function dropSchema(key: string, queryClient: QueryClient): Promise<void> {
    try {
        await client.documents.remove({ kind: MCP_SCHEMA_KIND, scope: MCP_SCHEMA_SCOPE, key });
        void invalidateRouters(queryClient, 'documents');
    } catch {
        // Already gone or never written.
    }
}

function McpPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const enabled = mounted && isAdmin;
    const list = useQuery({ ...orpc.mcp.list.queryOptions({ input: {} }), enabled });
    const schemasQuery = useQuery({ ...orpc.documents.list.queryOptions({ input: { kind: MCP_SCHEMA_KIND, scope: MCP_SCHEMA_SCOPE } }), enabled });
    const health = useQuery({ ...orpc.agentJobs.runtimeHealth.queryOptions({ input: {} }), enabled: mounted });
    const [editing, setEditing] = useState<McpServer | 'new' | null>(null);
    const [editingSchema, setEditingSchema] = useState<McpServer | null>(null);
    const [importing, setImporting] = useState(false);
    const { records, testing, runningAll, runTest, runAll } = useConnectionTest();

    const refresh = () => void invalidateRouters(queryClient, 'mcp');
    const remove = useMutation(orpc.mcp.remove.mutationOptions({ onSuccess: () => { toast.success('MCP server removed'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const save = useMutation(orpc.mcp.save.mutationOptions({ onSuccess: refresh, onError: (error) => toast.error(error.message) }));

    if (mounted && !isAdmin) return <Notice tone="warn" title="Administrators only">MCP servers are configured by administrators.</Notice>;

    const servers = list.data?.servers ?? [];
    const enabledServers = servers.filter((server) => server.enabled);
    const runtime = health.data;
    const schemas = new Map<string, McpInputSchema>((schemasQuery.data?.documents ?? []).map((document) => [document.key, parseInputSchema(document.data)]));
    const schemaFor = (server: McpServer): McpInputSchema => schemas.get(server.name) ?? EMPTY_SCHEMA;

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
                        {servers.length ? <CardDescription>{servers.length} configured, {enabledServers.length} enabled</CardDescription> : null}
                        <CardAction className="flex flex-wrap items-center gap-2">
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={!servers.length}
                                title="Names, addresses and switches only: tokens stay on this server."
                                onClick={() => downloadText('mcp-servers.json', exportMcpConfig(servers), 'application/json;charset=utf-8')}
                            >
                                <DownloadIcon /> Export
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
                                <UploadIcon /> Import
                            </Button>
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={!enabledServers.length || runningAll}
                                title="Tests every enabled server, one after another."
                                onClick={() => void runAll(enabledServers)}
                            >
                                <ZapIcon /> Test all{runningAll ? '…' : ''}
                            </Button>
                            <Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>
                        </CardAction>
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
                            <div className="grid gap-4 lg:grid-cols-2">
                                {servers.map((server) => (
                                    <ServerCard
                                        key={server.id}
                                        server={server}
                                        schema={schemaFor(server)}
                                        record={records[server.id]}
                                        testing={Boolean(testing[server.id])}
                                        onTest={() => runTest(server)}
                                        onEdit={() => setEditing(server)}
                                        onEditSchema={() => setEditingSchema(server)}
                                        onToggle={(value) => save.mutate({ id: server.id, name: server.name, url: server.url, enabled: value })}
                                        onRemove={() => remove.mutate({ id: server.id }, { onSuccess: () => void dropSchema(server.name, queryClient) })}
                                    />
                                ))}
                            </div>
                        )}
                        {schemasQuery.isError ? (
                            <p className="mt-3 text-xs text-destructive">Input schemas could not be loaded: {schemasQuery.error.message} Projects fall back to raw headers.</p>
                        ) : null}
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
                            <li className="flex gap-2"><CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" /> <span>Tokens are stored encrypted and sent as <code>Authorization: Bearer …</code>; they never appear in the session or on this page.</span></li>
                            <li className="flex gap-2"><CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" /> <span>An input schema is a versioned document: each project renders one field per input instead of raw header lines.</span></li>
                            <li className="flex gap-2"><CircleSlashIcon className="mt-0.5 size-3.5 shrink-0 text-warning" /> <span>Servers must be reachable from <strong>worker containers</strong>: a server on this machine is <code>http://host.docker.internal:PORT</code> and must listen on <code>0.0.0.0</code>.</span></li>
                            <li className="flex gap-2"><CircleSlashIcon className="mt-0.5 size-3.5 shrink-0 text-warning" /> <span>A server that cannot start is skipped for that job; the run continues with the local tools. Test results are kept in this browser only, not on the server.</span></li>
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

            {editingSchema ? (
                <SchemaEditorDialog server={editingSchema} schema={schemaFor(editingSchema)} onClose={() => setEditingSchema(null)} />
            ) : null}

            {importing ? (
                <ConfigImportDialog existingNames={servers.map((server) => server.name)} onClose={() => setImporting(false)} onImported={refresh} />
            ) : null}
        </div>
    );
}

function ServerDialog({ server, onClose, onSaved }: { server: McpServer | null; onClose: () => void; onSaved: () => void }) {
    const queryClient = useQueryClient();
    const [name, setName] = useState(server?.name ?? '');
    const [url, setUrl] = useState(server?.url ?? '');
    const [token, setToken] = useState('');
    const [enabled, setEnabled] = useState(server?.enabled ?? true);
    const save = useMutation(orpc.mcp.save.mutationOptions({
        onSuccess: (value) => {
            toast.success(server ? 'MCP server saved' : 'MCP server added');
            if (server && value.server.name !== server.name) void moveSchema(server.name, value.server.name, queryClient);
            onSaved();
        },
        onError: (error) => toast.error(error.message),
    }));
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
