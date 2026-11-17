import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { GitMergeIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Field, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

/** Auto-merge of one pull request: read its state, then turn it on with a method or off. */
export function GithubAutoMerge({ status }: { status: HostStatus }) {
    const [repository, setRepository] = useState(status.repositories[0]?.fullName ?? '');
    const [number, setNumber] = useState('');
    const [method, setMethod] = useState<'merge' | 'squash' | 'rebase'>('squash');
    const mergeNumber = Number(number);
    const ready = Boolean(repository) && Number.isInteger(mergeNumber) && mergeNumber > 0;
    const state = useQuery({
        ...orpc.codeHost.pullRequestAutoMerge.queryOptions({ input: { platform: 'github', repositoryFullName: repository, number: mergeNumber } }),
        enabled: ready,
        staleTime: 15_000,
        retry: false,
    });
    const set = useMutation(
        orpc.codeHost.setPullRequestAutoMerge.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the change');
                else {
                    toast.success(result.state?.enabled ? `Auto-merge on (${result.state.method ?? method})` : 'Auto-merge off');
                    void state.refetch();
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!status.repositories.length) return null;
    const current = state.data;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><GitMergeIcon className="size-4" />Auto-merge{current ? <DataSourceBadge source="measured" detail="Read from the pull request's auto-merge state on GitHub." /> : null}</CardTitle>
                <CardDescription>Merge a pull request by itself once its checks pass. The method is what we ask GitHub to use; GitHub refuses the change when the pull request or repository does not allow it.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-48 flex-1">
                        <SelectField label="Repository" value={repository} options={status.repositories.map((entry) => ({ value: entry.fullName, label: entry.fullName }))} onChange={(value) => setRepository(String(value))} />
                    </div>
                    <Field label="Pull request" htmlFor="gh-auto-merge-pr">
                        <Input id="gh-auto-merge-pr" className="w-28" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" />
                    </Field>
                    <div className="w-36">
                        <SelectField label="Method" value={method} options={[{ value: 'merge', label: 'Merge' }, { value: 'squash', label: 'Squash' }, { value: 'rebase', label: 'Rebase' }]} onChange={(value) => setMethod(value as 'merge' | 'squash' | 'rebase')} />
                    </div>
                </div>
                {state.isLoading ? <p className="text-sm text-muted-foreground">Reading auto-merge…</p> : state.isError ? (
                    <Notice tone="warn" title="Could not read auto-merge">{state.error.message}</Notice>
                ) : current ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                        <Badge variant={current.enabled ? 'default' : 'secondary'} className="font-normal">{current.enabled ? `on · ${current.method ?? 'default method'}` : 'off'}</Badge>
                        {current.enabledBy ? <span className="text-xs text-muted-foreground">by {current.enabledBy}</span> : null}
                        <span className="text-xs text-muted-foreground">{current.mergeable === null ? 'GitHub is still computing mergeability' : current.mergeable ? 'mergeable' : 'not mergeable yet'}</span>
                        {current.notes.map((note) => <span key={note} className="text-xs text-muted-foreground">{note}</span>)}
                    </div>
                ) : ready && !state.isLoading ? <p className="text-sm text-muted-foreground">This pull request was not found.</p> : null}
                <div className="flex flex-wrap gap-2">
                    <LoadingButton size="sm" loading={set.isPending} disabled={!ready || Boolean(current?.enabled)} onClick={() => set.mutate({ platform: 'github', repositoryFullName: repository, number: mergeNumber, enabled: true, method })}>
                        Enable auto-merge
                    </LoadingButton>
                    <LoadingButton size="sm" variant="outline" loading={set.isPending} disabled={!ready || !current?.enabled} onClick={() => set.mutate({ platform: 'github', repositoryFullName: repository, number: mergeNumber, enabled: false })}>
                        Turn off
                    </LoadingButton>
                </div>
            </CardContent>
        </Card>
    );
}
