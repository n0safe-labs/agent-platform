import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ServerIcon, ShieldAlertIcon, ZapIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { LoadingButton, SwitchField } from '@/components/app/kit';
import type { McpServer } from '@/components/mcp/server-card';
import { RequiredInputs } from '@/components/mcp/required-inputs';
import { useConnectionTest } from '@/components/mcp/use-connection-test';
import { renderHeaderLines, secretHeaderNames, validateHeaderLines } from '@/components/projects/mcp-headers';
import { Section } from '@/components/projects/section';
import type { TabProps } from '@/components/projects/types';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { MCP_SCHEMA_KIND, MCP_SCHEMA_SCOPE, looksSecret, missingRequired, parseInputSchema, writeHeader, type McpInputSchema } from '@/lib/mcp-schema';

/**
 * Which MCP servers this project may use, the headers they need (API keys, tenant ids), and — when the
 * administrator defined one — a typed field per required input instead of raw `Name: value` lines.
 */
export function McpTab({ draft, set }: TabProps) {
    const { isAdmin } = useAuth();
    const servers = useQuery({ ...orpc.mcp.list.queryOptions({ input: {} }), enabled: isAdmin });
    const schemasQuery = useQuery({ ...orpc.documents.list.queryOptions({ input: { kind: MCP_SCHEMA_KIND, scope: MCP_SCHEMA_SCOPE } }), enabled: isAdmin });
    const { records, testing, runTest } = useConnectionTest();
    const [problems, setProblems] = useState<Record<string, string[]>>({});
    /** Raw advanced text per server, kept next to the typed fields so both editors show the same headers. */
    const [raw, setRaw] = useState<Record<string, string>>({});
    const configured = Object.keys(draft.mcpServers).length > 0;
    const rows = servers.data?.servers ?? [];
    const schemas = new Map<string, McpInputSchema>((schemasQuery.data?.documents ?? []).map((document) => [document.key, parseInputSchema(document.data)]));
    const schemaFor = (server: McpServer): McpInputSchema => schemas.get(server.name) ?? { inputs: [] };
    // The stored global token already travels as `Authorization: Bearer …`, so that input is covered.
    const inputsFor = (server: McpServer) => schemaFor(server).inputs.filter((input) => !(server.tokenSet && input.key.toLowerCase() === 'authorization'));
    const missingFor = (server: McpServer) => missingRequired({ inputs: inputsFor(server) }, draft.mcpServers[server.name]?.headers);

    const update = (name: string, patch: { enabled?: boolean; headers?: Record<string, string> }) => {
        // The first change turns the implicit "all globally enabled" into this project's explicit list, so the other
        // servers keep the state they were showing.
        const base = configured
            ? draft.mcpServers
            : Object.fromEntries(rows.map((server) => [server.name, { enabled: server.enabled, headers: {} }]));
        const current = base[name] ?? {};
        set({ mcpServers: { ...base, [name]: { ...current, ...patch } } });
    };
    // A project list runs every server it names unless that entry is switched off; absence means "not used here".
    const isOn = (name: string, globalEnabled: boolean) =>
        configured ? Object.hasOwn(draft.mcpServers, name) && draft.mcpServers[name]?.enabled !== false : globalEnabled;
    const enabledCount = rows.filter((server) => isOn(server.name, server.enabled)).length;
    const blocked = rows.filter((server) => isOn(server.name, server.enabled) && missingFor(server).length > 0);

    const writeHeaders = (name: string, text: string) => {
        const result = validateHeaderLines(text);
        setRaw((state) => ({ ...state, [name]: text }));
        setProblems((current) => ({ ...current, [name]: result.errors }));
        update(name, { headers: result.headers });
    };

    /** A typed input edits the same header map, and the raw view follows. */
    const writeInput = (server: McpServer, key: string, value: string) => {
        const headers = writeHeader(draft.mcpServers[server.name]?.headers, key, value);
        setRaw((state) => ({ ...state, [server.name]: renderHeaderLines(headers) }));
        update(server.name, { headers });
    };

    return (
        <div className="grid gap-8">
            <Alert>
                <ShieldAlertIcon />
                <AlertTitle>Administrators only</AlertTitle>
                <AlertDescription>These headers are credentials for the MCP servers this project uses. They are stored with the project policy and sent only to the selected server inside the worker. A stored server token is never shown here; only whether one exists.</AlertDescription>
            </Alert>

            {blocked.length ? (
                <Alert variant="destructive">
                    <ShieldAlertIcon />
                    <AlertTitle>Required inputs are missing</AlertTitle>
                    <AlertDescription>
                        <span>Fill these before saving; jobs that reach the server fail at connect time otherwise.</span>
                        <ul className="mt-1 grid gap-0.5">
                            {blocked.map((server) => (
                                <li key={server.id}>{server.name}: {missingFor(server).map((input) => input.label).join(', ')}</li>
                            ))}
                        </ul>
                    </AlertDescription>
                </Alert>
            ) : null}

            <Section title="MCP servers" hint="A project with no selection uses every globally enabled server. Selecting any server makes this list the project's own set: a named server runs unless you switch it off here.">
                {!isAdmin ? (
                    <p className="text-sm text-muted-foreground">Only administrators can see or change MCP servers.</p>
                ) : servers.isLoading ? (
                    <p className="text-sm text-muted-foreground">Loading servers…</p>
                ) : servers.isError ? (
                    <p className="text-sm text-destructive">{servers.error.message}</p>
                ) : !rows.length ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground"><ServerIcon className="size-4" />No MCP server is registered yet. Add one under Integrations → MCP servers.</p>
                ) : (
                    <>
                        <p className="text-xs text-muted-foreground">
                            {configured ? 'This project has its own server list.' : 'Using every globally enabled server.'} {enabledCount} of {rows.length} reach this project&apos;s jobs.
                        </p>
                        <ul className="grid gap-3">
                            {rows.map((server) => {
                                const entry = draft.mcpServers[server.name];
                                const checked = isOn(server.name, server.enabled);
                                const schema = schemaFor(server);
                                const inputs = inputsFor(server);
                                const missing = missingFor(server);
                                const record = records[server.id];
                                const secrets = secretHeaderNames(entry?.headers);
                                const errors = problems[server.name] ?? [];
                                const toolCount = record?.ok ? record.tools.length : null;
                                return (
                                    <li key={server.id} className="grid gap-3 rounded-lg border p-3">
                                        <div className="flex flex-wrap items-start gap-3">
                                            <div className="min-w-0 flex-1">
                                                <p className="flex flex-wrap items-center gap-2 font-medium">
                                                    <ServerIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                                                    {server.name}
                                                    {!server.enabled ? <Badge variant="secondary" className="font-normal">Off globally</Badge> : null}
                                                    {server.tokenSet ? <Badge variant="outline" className="font-normal">Token stored</Badge> : null}
                                                    <Badge variant={checked ? 'default' : 'secondary'} className="font-normal">{checked ? 'Used here' : 'Not used here'}</Badge>
                                                </p>
                                                <p className="truncate text-xs text-muted-foreground" title={server.url}>{server.url}</p>
                                                <p className="text-xs text-muted-foreground">
                                                    {inputs.length} input{inputs.length === 1 ? '' : 's'} · {toolCount === null ? (record ? 'last test failed' : 'tools not tested') : `${toolCount} tool${toolCount === 1 ? '' : 's'}`}
                                                    {record ? ` · tested ${record.ok ? `in ${record.latencyMs} ms` : 'and failed'}` : ''}
                                                </p>
                                            </div>
                                            <SwitchField checked={checked} onChange={(enabled) => update(server.name, { enabled })} label={`Use ${server.name} here`} />
                                        </div>

                                        {checked && !server.enabled ? (
                                            <p className="text-xs text-warning">This server is switched off globally, so it stays unavailable until an operator enables it.</p>
                                        ) : null}

                                        {checked ? (
                                            <div className="grid gap-3">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <LoadingButton size="sm" variant="outline" loading={Boolean(testing[server.id])} onClick={() => runTest(server)}>
                                                        {testing[server.id] ? null : <ZapIcon />} Test connection
                                                    </LoadingButton>
                                                    {record ? (
                                                        <span className={`text-xs ${record.ok ? 'text-muted-foreground' : 'text-destructive'}`} aria-live="polite">
                                                            {record.ok ? `${record.tools.length} tool${record.tools.length === 1 ? '' : 's'} in ${record.latencyMs} ms` : record.error ?? 'Connection failed'}
                                                        </span>
                                                    ) : null}
                                                </div>

                                                {inputs.length ? (
                                                    <RequiredInputs
                                                        inputs={inputs}
                                                        headers={entry?.headers}
                                                        onChange={(key, value) => writeInput(server, key, value)}
                                                    />
                                                ) : (
                                                    <p className="text-xs text-muted-foreground">
                                                        {schema.inputs.length
                                                            ? 'Every input this server declares is covered by its stored token.'
                                                            : 'No input schema for this server yet. An administrator can define one under Integrations → MCP servers.'}
                                                    </p>
                                                )}

                                                {missing.length ? (
                                                    <p className="text-xs text-destructive" role="alert">
                                                        Missing required: {missing.map((input) => input.label).join(', ')}. A job that reaches this server fails until these are filled.
                                                    </p>
                                                ) : null}

                                                {inputs.some((input) => input.secret || looksSecret(input.key)) ? (
                                                    <p className="text-xs text-warning">
                                                        Secret fields are stored with this project and sent only to this server. They are masked here and never shown back from the stored server token.
                                                    </p>
                                                ) : null}

                                                <details className="rounded-md border px-3 py-2">
                                                    <summary className="cursor-pointer text-xs font-medium">Raw headers (advanced)</summary>
                                                    <div className="mt-2 grid gap-1.5">
                                                        <label htmlFor={`mcp-headers-${server.id}`} className="text-xs text-muted-foreground">
                                                            One <code>Name: value</code> per line. Use this for headers the schema does not list; the typed fields above and this editor share the same headers.
                                                        </label>
                                                        <Textarea
                                                            id={`mcp-headers-${server.id}`}
                                                            rows={3}
                                                            value={raw[server.name] ?? renderHeaderLines(entry?.headers)}
                                                            placeholder={'Authorization: Bearer …\nX-Tenant: acme'}
                                                            className="resize-y font-mono text-xs"
                                                            aria-invalid={errors.length > 0}
                                                            aria-describedby={errors.length ? `mcp-headers-error-${server.id}` : undefined}
                                                            onChange={(event) => writeHeaders(server.name, event.target.value)}
                                                        />
                                                        {errors.length ? (
                                                            <ul id={`mcp-headers-error-${server.id}`} className="grid gap-0.5 text-xs text-destructive" role="alert">
                                                                {errors.map((error) => <li key={error}>{error}</li>)}
                                                            </ul>
                                                        ) : null}
                                                        {secrets.length ? (
                                                            <p className="text-xs text-warning">
                                                                {secrets.join(', ')} {secrets.length === 1 ? 'looks' : 'look'} like a credential. It is stored with the project and sent only to this server; prefer the stored token when it covers the same access.
                                                            </p>
                                                        ) : null}
                                                    </div>
                                                </details>

                                                <p className="text-xs text-muted-foreground">
                                                    {server.tokenSet
                                                        ? 'A token is already stored for this server: add only the headers it asks for beyond that.'
                                                        : 'Add every header the server requires (often Authorization); a missing one shows up as a connection error when the job runs.'}
                                                </p>
                                            </div>
                                        ) : null}
                                    </li>
                                );
                            })}
                        </ul>
                    </>
                )}
            </Section>
        </div>
    );
}
