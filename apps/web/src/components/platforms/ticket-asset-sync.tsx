import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PaperclipIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { pluginJson } from './plugin-api';
import type { HostStatus } from './types';

type Report = {
    ok: boolean;
    mirrored: boolean;
    supported: boolean;
    copied: Array<{ name: string; from: string; to: string | null }>;
    linked: Array<{ title: string; url: string; to: string }>;
    skipped: string[];
    notes: string[];
};

/**
 * Preview and apply the attachment/link copy between a ticket and its mirror. The work is done by the Jira plugin's
 * route (it talks to both platforms through the plugin registry), whichever platform the ticket is on.
 */
export function TicketAssetSync({ status }: { status: HostStatus }) {
    const queryClient = useQueryClient();
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [number, setNumber] = useState('');
    const ticket = Number(number);
    const ready = Boolean(scope) && Number.isInteger(ticket) && ticket > 0;
    const preview = useQuery({
        queryKey: ['ticket-asset-sync', scope, ticket],
        enabled: ready,
        retry: false,
        queryFn: () => pluginJson<Report>('jira', `ticket-sync?${new URLSearchParams({ scope, number: String(ticket) })}`),
    });
    const apply = useMutation({
        mutationFn: () => pluginJson<Report>('jira', `ticket-sync?${new URLSearchParams({ scope, number: String(ticket) })}`, { method: 'POST' }),
        onSuccess: (report) => {
            toast.success(`${report.copied.length} attachment(s) and ${report.linked.length} link(s) synced`);
            void queryClient.invalidateQueries({ queryKey: ['ticket-asset-sync', scope, ticket] });
        },
        onError: (error) => toast.error(error.message),
    });
    const report = preview.data;
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PaperclipIcon className="size-4" />Mirror attachments and links</CardTitle>
                <CardDescription>Copy the files and external links of a ticket to its mirror, both ways.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title={`${status.plugin.name} is not connected`}>Connect {status.plugin.name} on the Platforms page to preview and copy attachments and links.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PaperclipIcon className="size-4" />Mirror attachments and links{report ? <DataSourceBadge source="measured" detail="Preview read from both sides of the mirror; nothing is copied until you press Copy now." /> : null}</CardTitle>
                <CardDescription>Copy the files and external links of a ticket to its mirror, both ways. Existing items are left alone; files are capped at 10 MB and 10 per direction. Needs Jira connected as the sync route's host. Only an administrator can apply the copy.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-44 flex-1">
                        <SelectField label="Project" value={scope} options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))} onChange={(value) => setScope(String(value))} />
                    </div>
                    <Field label="Ticket" htmlFor="asset-sync-ticket" hint="A ticket that already has a mirror.">
                        <Input id="asset-sync-ticket" className="w-28" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" />
                    </Field>
                    <LoadingButton size="sm" loading={apply.isPending} disabled={!ready || !report?.mirrored || !report.supported} onClick={() => apply.mutate()}>
                        <PaperclipIcon />Copy now
                    </LoadingButton>
                </div>
                {!ready ? null : preview.isLoading ? (
                    <p className="text-sm text-muted-foreground">Checking the mirror…</p>
                ) : preview.isError ? (
                    <Notice tone="warn" title="Could not read the mirror">{preview.error.message}</Notice>
                ) : report && !report.mirrored ? (
                    <Notice tone="info" title="No mirror yet">{report.notes[0] ?? 'Create the mirror on this ticket first.'}</Notice>
                ) : report && !report.supported ? (
                    <Notice tone="info" title="One side cannot share attachments">{report.notes.join(' ')}</Notice>
                ) : report ? (
                    <div className="grid gap-2 text-sm">
                        {report.copied.length ? (
                            <ul className="grid gap-0.5">
                                {report.copied.map((entry) => (
                                    <li key={`${entry.name}-${entry.from}`} className="break-words text-xs">📎 {entry.name} · {entry.from} → {entry.to ?? '?'}</li>
                                ))}
                            </ul>
                        ) : null}
                        {report.linked.length ? (
                            <ul className="grid gap-0.5">
                                {report.linked.map((entry) => (
                                    <li key={`${entry.url}-${entry.to}`} className="break-words text-xs">🔗 <a href={entry.url} target="_blank" rel="noreferrer" className="break-all underline underline-offset-4">{entry.title || entry.url}</a> → {entry.to}</li>
                                ))}
                            </ul>
                        ) : null}
                        {!report.copied.length && !report.linked.length ? <p className="text-xs text-muted-foreground">{report.notes[0] ?? 'Nothing to copy.'}</p> : null}
                        {report.skipped.map((message) => <p key={message} className="text-xs text-warning">{message}</p>)}
                    </div>
                ) : null}
            </CardContent>
        </Card>
    );
}
