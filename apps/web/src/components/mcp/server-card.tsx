import { CableIcon, ListChecksIcon, PencilIcon, Trash2Icon, ZapIcon } from 'lucide-react';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { ConfirmDialog, LoadingButton, StatusBadge, SwitchField } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { inputCount, type McpInputSchema } from '@/lib/mcp-schema';
import { serverHealth, type McpTestRecord } from '@/lib/mcp-test-cache';

export type McpServer = InferContractRouterOutputs<AppContract>['mcp']['list']['servers'][number];

const HEALTH = {
    ok: { tone: 'ok', label: 'Healthy' },
    error: { tone: 'err', label: 'Last test failed' },
    untested: { tone: 'plain', label: 'Not tested' },
    disabled: { tone: 'plain', label: 'Disabled' },
} as const;

/** One server: what it is, whether it answers, what it offers, and the schema of the headers it needs. */
export function ServerCard({ server, schema, record, testing, onTest, onEdit, onEditSchema, onToggle, onRemove }: {
    server: McpServer;
    schema: McpInputSchema;
    record: McpTestRecord | undefined;
    testing: boolean;
    onTest: () => void;
    onEdit: () => void;
    onEditSchema: () => void;
    onToggle: (enabled: boolean) => void;
    onRemove: () => void;
}) {
    const health = serverHealth(server.enabled, record);
    const inputs = inputCount(schema);
    const tools = record?.ok ? record.tools : [];

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    <CableIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                    {server.name}
                    <StatusBadge tone={HEALTH[health].tone} pulse={testing}>{HEALTH[health].label}</StatusBadge>
                    {server.tokenSet ? <Badge variant="outline" className="font-normal" title="A token is stored; its value is never sent back to this page.">Token stored</Badge> : null}
                    {!server.enabled ? <Badge variant="secondary" className="font-normal">Off globally</Badge> : null}
                </CardTitle>
                <CardDescription className="break-all"><code className="text-xs">{server.url}</code></CardDescription>
                <CardAction>
                    <Button size="icon-sm" variant="ghost" aria-label={`Edit ${server.name}`} onClick={onEdit}><PencilIcon /></Button>
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <SwitchField checked={server.enabled} onChange={onToggle} label="Enabled" title={`${server.enabled ? 'Disable' : 'Enable'} ${server.name}`} />
                    <LoadingButton size="sm" variant="outline" loading={testing} onClick={onTest}>
                        {testing ? null : <ZapIcon />} Test connection
                    </LoadingButton>
                    <Button size="sm" variant="outline" onClick={onEditSchema}>
                        <ListChecksIcon /> {inputs ? `Inputs (${inputs})` : 'Define inputs'}
                    </Button>
                    <span className="ml-auto text-xs text-muted-foreground">{server.updatedAt ? `Updated ${relativeTime(server.updatedAt)}` : null}</span>
                    <ConfirmDialog
                        destructive
                        title={`Remove ${server.name}?`}
                        description="New jobs stop using it, its stored token is deleted, and its input schema is removed. Running jobs keep the tools they started with."
                        confirmLabel="Remove server"
                        onConfirm={onRemove}
                    >
                        <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" aria-label={`Remove ${server.name}`}><Trash2Icon /></Button>
                    </ConfirmDialog>
                </div>

                <div className="grid gap-1 text-xs" aria-live="polite">
                    {testing ? (
                        <p className="text-muted-foreground">Connecting…</p>
                    ) : record ? (
                        <p className={record.ok ? 'text-muted-foreground' : 'text-destructive'}>
                            {record.ok
                                ? `Connected in ${record.latencyMs} ms · ${tools.length} tool${tools.length === 1 ? '' : 's'}`
                                : `Failed after ${record.latencyMs} ms · ${record.error ?? 'Unknown error'}`}
                            {' · '}{relativeTime(record.at)}
                        </p>
                    ) : (
                        <p className="text-muted-foreground">Not tested from this browser yet.</p>
                    )}
                    {tools.length ? (
                        <details className="rounded-md border px-2 py-1.5">
                            <summary className="cursor-pointer text-muted-foreground">{tools.length} tool{tools.length === 1 ? '' : 's'} exposed</summary>
                            <ul className="mt-1.5 grid gap-0.5 font-mono text-[11px]">
                                {tools.map((tool) => <li key={tool} className="break-all">{tool}</li>)}
                            </ul>
                        </details>
                    ) : null}
                    <p className="text-muted-foreground">
                        {inputs
                            ? `${inputs} input${inputs === 1 ? '' : 's'} defined: ${schema.inputs.map((input) => input.label).join(', ')}.`
                            : 'No input schema yet: projects only offer raw headers for this server.'}
                    </p>
                    <p className="text-muted-foreground">
                        The test endpoint lists tools only. Browsing MCP resources and prompts needs a backend endpoint; this page does not invent them.
                    </p>
                </div>
            </CardContent>
        </Card>
    );
}
