import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { GitPullRequestIcon, ThumbsDownIcon, ThumbsUpIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

/** Merge-request review parity on GitLab: approve, withdraw, request changes or leave a review note. */
export function GitlabReviews({ status }: { status: HostStatus }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [number, setNumber] = useState('');
    const [body, setBody] = useState('');
    const mr = Number(number);
    const ready = Boolean(scope) && Number.isInteger(mr) && mr > 0;
    const reviews = useQuery({
        ...orpc.codeHost.pullRequestReviews.queryOptions({ input: { platform: 'gitlab', repositoryFullName: scope, limit: 5 } }),
        enabled: Boolean(scope),
        staleTime: 30_000,
        retry: false,
    });
    const submit = useMutation(
        orpc.codeHost.submitPullRequestReview.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitLab refused the review');
                else {
                    toast.success(result.state === 'APPROVED' ? 'Merge request approved' : 'Review note posted');
                    setBody('');
                    void reviews.refetch();
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const revoke = useMutation(
        orpc.codeHost.revokePullRequestReview.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitLab refused to withdraw the approval');
                else {
                    toast.success('Approval withdrawn');
                    void reviews.refetch();
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><GitPullRequestIcon className="size-4" />Merge-request reviews</CardTitle>
                <CardDescription>Approve, withdraw, request changes or comment on a merge request as the bot.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title="GitLab is not connected">Add the GitLab address and access token on the Platforms page to read and write merge-request reviews.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><GitPullRequestIcon className="size-4" />Merge-request reviews{reviews.data ? <DataSourceBadge source={reviews.data.reviews.length ? 'measured' : 'unreported'} detail={reviews.data.reviews.length ? `${reviews.data.reviews.length} approval(s) reported across the 5 most recently updated merge requests.` : 'No approval was reported. A GitLab instance without the approvals endpoint reports none, so this is not proof that none were given.'} /> : null}</CardTitle>
                <CardDescription>Approve, withdraw an approval, request changes or leave a review note as the bot. Only the 5 most recently updated merge requests are checked.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-48 flex-1">
                        <SelectField label="Project" value={scope} options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))} onChange={(value) => setScope(String(value))} />
                    </div>
                    <Field label="Merge request" htmlFor="gl-mr">
                        <Input id="gl-mr" className="w-28" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="12" />
                    </Field>
                </div>
                {reviews.isLoading ? <Skeleton className="h-12" /> : reviews.isError ? (
                    <Notice tone="warn" title="Could not read the approvals">{reviews.error.message}</Notice>
                ) : reviews.data?.reviews.length ? (
                    <ul className="grid gap-1">
                        {reviews.data.reviews.map((review) => (
                            <li key={`${review.number}-${review.author}`} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                <Badge variant="secondary" className="font-normal">!{review.number}</Badge>
                                <StatusBadge tone={review.state === 'APPROVED' ? 'ok' : 'plain'}>{review.state.toLowerCase()}</StatusBadge>
                                <span className="text-xs text-muted-foreground">{review.author}</span>
                                <span className="min-w-0 flex-1 truncate">{review.title}</span>
                                <a href={review.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                            </li>
                        ))}
                    </ul>
                ) : <p className="text-sm text-muted-foreground">No approval was reported for the 5 most recently updated merge requests. A GitLab instance without the approvals endpoints reports none; that is not proof that none were given.</p>}
                <Field label="Review note" htmlFor="gl-review-body" hint="Required for a change request or a comment; an approval can leave it empty.">
                    <Textarea id="gl-review-body" rows={4} value={body} onChange={(event) => setBody(event.target.value)} />
                </Field>
                <div className="flex flex-wrap gap-2">
                    <LoadingButton size="sm" loading={submit.isPending} disabled={!ready} onClick={() => submit.mutate({ platform: 'gitlab', repositoryFullName: scope, number: mr, event: 'approve' })}><ThumbsUpIcon />Approve</LoadingButton>
                    <LoadingButton size="sm" variant="outline" loading={revoke.isPending} disabled={!ready} onClick={() => revoke.mutate({ platform: 'gitlab', repositoryFullName: scope, number: mr })}><ThumbsDownIcon />Withdraw</LoadingButton>
                    <LoadingButton size="sm" variant="outline" loading={submit.isPending} disabled={!ready || !body.trim()} onClick={() => submit.mutate({ platform: 'gitlab', repositoryFullName: scope, number: mr, event: 'request_changes', body: body.trim() })}>Request changes</LoadingButton>
                    <LoadingButton size="sm" variant="ghost" loading={submit.isPending} disabled={!ready || !body.trim()} onClick={() => submit.mutate({ platform: 'gitlab', repositoryFullName: scope, number: mr, event: 'comment', body: body.trim() })}>Comment</LoadingButton>
                </div>
                <p className="text-xs text-muted-foreground">GitLab has no request-changes state: that decision is posted as a review note that says so.</p>
            </CardContent>
        </Card>
    );
}
