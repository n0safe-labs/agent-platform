import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

/** Create a mirrored ticket on a linked platform (once) and show the status on both sides. */
export function PlatformMirror({ status, platform }: { status: HostStatus; platform: string }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [number, setNumber] = useState('');
    const [targetPlatform, setTargetPlatform] = useState('');
    const [targetScope, setTargetScope] = useState('');
    const ticket = Number(number);
    const ready = Boolean(scope) && Number.isInteger(ticket) && ticket > 0 && Boolean(targetPlatform) && Boolean(targetScope);
    const platforms = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), staleTime: 60_000, retry: false });
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), staleTime: 60_000, retry: false });
    const mirrorStatus = useQuery({
        ...orpc.codeHost.mirrorStatus.queryOptions({ input: { platform, repositoryFullName: scope, number: ticket || 1 } }),
        enabled: Boolean(scope) && Number.isInteger(ticket) && ticket > 0,
        staleTime: 15_000,
        retry: false,
    });
    const mirror = useMutation(
        orpc.codeHost.mirrorTicket.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'The mirror could not be created');
                else toast.success(result.deduped ? 'This ticket is already mirrored' : `Mirrored to ${result.target?.platform} #${result.target?.number}`);
                void mirrorStatus.refetch();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const targets = (platforms.data?.platforms ?? []).filter((entry) => entry.enabled && entry.id !== platform && entry.provides.includes('work-source'));
    const targetScopes = (scopes.data?.scopes ?? []).filter((entry) => entry.platform === targetPlatform);
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><Link2Icon className="size-4" />Ticket sync</CardTitle>
                <CardDescription>Create a mirrored ticket on a linked platform, with a link back on both. Creating it twice returns the same mirror.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-44 flex-1">
                        <SelectField label="Project" value={scope} options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))} onChange={(value) => setScope(String(value))} />
                    </div>
                    <Field label="Ticket" htmlFor="mirror-number">
                        <Input id="mirror-number" className="w-28" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" />
                    </Field>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-40 flex-1">
                        <SelectField label="Mirror to" value={targetPlatform} options={targets.map((entry) => ({ value: entry.id, label: entry.name }))} onChange={(value) => { setTargetPlatform(String(value)); setTargetScope(''); }} placeholder="Pick a platform…" />
                    </div>
                    <div className="min-w-40 flex-1">
                        <SelectField label="Target project" value={targetScope} options={targetScopes.map((entry) => ({ value: entry.id, label: entry.label }))} onChange={(value) => setTargetScope(String(value))} disabled={!targetPlatform} placeholder="Pick a project…" />
                    </div>
                </div>
                <div>
                    <LoadingButton size="sm" loading={mirror.isPending} disabled={!ready} onClick={() => mirror.mutate({ platform, repositoryFullName: scope, number: ticket, targetPlatform, targetScope })}>Create mirror</LoadingButton>
                </div>
                {!targets.length ? <p className="text-xs text-muted-foreground">Connect a second source of work (Jira, GitLab or GitHub) to mirror tickets onto it.</p> : null}
                {mirrorStatus.isError ? <Notice tone="warn" title="Could not read the mirror status">{mirrorStatus.error.message}</Notice> : null}
                {mirrorStatus.data?.mirrors.length ? (
                    <div className="grid gap-1 rounded-md border px-2.5 py-2">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                            <Badge variant="secondary" className="font-normal">{scope}#{ticket}</Badge>
                            <StatusBadge tone="plain">{mirrorStatus.data.status ?? 'unknown'}</StatusBadge>
                        </div>
                        {mirrorStatus.data.mirrors.map((entry) => (
                            <div key={`${entry.platform}-${entry.repositoryFullName}-${entry.number}`} className="flex flex-wrap items-center gap-2 text-sm">
                                <Link2Icon className="size-3.5 text-muted-foreground" />
                                <Badge variant="secondary" className="font-normal">{entry.repositoryFullName}#{entry.number}</Badge>
                                <StatusBadge tone="plain">{entry.status ?? 'unknown'}</StatusBadge>
                                {entry.url ? <a href={entry.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a> : null}
                            </div>
                        ))}
                    </div>
                ) : null}
            </CardContent>
        </Card>
    );
}
