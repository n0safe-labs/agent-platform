import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FileCode2Icon, UserCheckIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, Notice, toast } from '@/components/app/kit';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { orpc } from '@/lib/api';

const PLATFORM = 'github';

/** Code owners of a pull request's changed files, read from CODEOWNERS at one ref, and one click to request them. */
export function GithubReviewers({ repository }: { repository: string }) {
    const [number, setNumber] = useState('');
    const [ref, setRef] = useState('');
    const [picked, setPicked] = useState<string[]>([]);
    const pullNumber = Number(number);
    const ready = Number.isInteger(pullNumber) && pullNumber > 0;
    const owners = useQuery({
        ...orpc.codeHost.codeOwners.queryOptions({
            input: { platform: PLATFORM, repositoryFullName: repository, ...(ref.trim() ? { ref: ref.trim() } : {}), ...(ready ? { number: pullNumber } : {}) },
        }),
        enabled: Boolean(repository) && ready,
        staleTime: 60_000,
        retry: false,
    });
    const request = useMutation(
        orpc.codeHost.requestReviewers.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the request');
                else toast.success(`Requested ${result.requested.join(', ') || 'the reviewers'}`);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const toggle = (login: string) => setPicked((current) => (current.includes(login) ? current.filter((entry) => entry !== login) : [...current, login]));
    return (
        <section className="grid gap-2 lg:col-span-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><FileCode2Icon className="size-3.5" />CODEOWNERS reviewers</h3>
            <div className="flex flex-wrap items-end gap-2">
                <Field label="Pull request" htmlFor="codeowners-pr">
                    <Input id="codeowners-pr" className="w-32" inputMode="numeric" value={number} onChange={(event) => { setNumber(event.target.value); setPicked([]); }} placeholder="12" />
                </Field>
                <Field label="CODEOWNERS ref (optional)" htmlFor="codeowners-ref">
                    <Input id="codeowners-ref" className="w-56" value={ref} onChange={(event) => setRef(event.target.value)} placeholder="main" />
                </Field>
            </div>
            {!ready ? (
                <p className="text-sm text-muted-foreground">Type a pull request number to read its changed files and their code owners.</p>
            ) : owners.isLoading ? (
                <Skeleton className="h-12" />
            ) : owners.isError ? (
                <Notice tone="warn" title="Could not read CODEOWNERS">{owners.error.message}</Notice>
            ) : !owners.data ? (
                <p className="text-sm text-muted-foreground">This platform does not expose CODEOWNERS.</p>
            ) : owners.data.missing ? (
                <p className="text-sm text-muted-foreground">No CODEOWNERS file at {owners.data.ref}.</p>
            ) : owners.data.owners.length ? (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        {owners.data.owners.map((owner) => {
                            const login = owner.replace(/^@/, '');
                            if (owner.includes('/')) return <Badge key={owner} variant="outline" className="font-normal" title="Teams cannot be requested through the API">{owner} (team)</Badge>;
                            return (
                                <label key={owner} className="flex items-center gap-1.5 text-xs">
                                    <input type="checkbox" checked={picked.includes(login)} onChange={() => toggle(login)} />
                                    {owner}
                                </label>
                            );
                        })}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <LoadingButton size="sm" loading={request.isPending} disabled={!picked.length} onClick={() => request.mutate({ platform: PLATFORM, repositoryFullName: repository, number: pullNumber, logins: picked })}>
                            <UserCheckIcon />Request {picked.length || ''} reviewer{picked.length === 1 ? '' : 's'}
                        </LoadingButton>
                        <span className="text-xs text-muted-foreground">{owners.data.source} · {owners.data.files.length} changed file{owners.data.files.length === 1 ? '' : 's'} · {owners.data.rules.length} rule{owners.data.rules.length === 1 ? '' : 's'}</span>
                    </div>
                </>
            ) : (
                <p className="text-sm text-muted-foreground">No CODEOWNERS rule matches the changed files.</p>
            )}
            {owners.data?.notes.length ? <ul className="grid gap-0.5 text-xs text-muted-foreground">{owners.data.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
            <p className="text-xs text-muted-foreground">Reading CODEOWNERS needs contents-read; requesting reviewers needs pull-requests-write.</p>
        </section>
    );
}
