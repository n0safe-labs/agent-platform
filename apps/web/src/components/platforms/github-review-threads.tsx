import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2Icon, MessageSquareIcon, RotateCcwIcon, SendIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, toast } from '@/components/app/kit';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

const PLATFORM = 'github';

/** Inline review threads of one pull request: read the conversation, reply or resolve it. */
export function GithubReviewThreads({ repository }: { repository: string }) {
    const [number, setNumber] = useState('');
    const [replying, setReplying] = useState<string | null>(null);
    const [body, setBody] = useState('');
    const queryClient = useQueryClient();
    const pullNumber = Number(number);
    const ready = Number.isInteger(pullNumber) && pullNumber > 0;
    const threads = useQuery({
        ...orpc.codeHost.reviewThreads.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository, number: pullNumber } }),
        enabled: Boolean(repository) && ready,
        staleTime: 30_000,
        retry: false,
    });
    const refresh = () => void queryClient.invalidateQueries({ queryKey: orpc.codeHost.reviewThreads.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository, number: pullNumber } }) });
    const reply = useMutation(
        orpc.codeHost.replyReviewThread.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the reply');
                else {
                    toast.success('Reply posted');
                    setReplying(null);
                    setBody('');
                }
                refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const resolve = useMutation(
        orpc.codeHost.resolveReviewThread.mutationOptions({
            onSuccess: (result, variables) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the change');
                else toast.success(variables.resolved ? 'Thread resolved' : 'Thread reopened');
                refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <section className="grid gap-2 lg:col-span-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><MessageSquareIcon className="size-3.5" />Inline review threads</h3>
            <Field label="Pull request number" htmlFor="threads-pr">
                <Input id="threads-pr" className="w-32" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="12" />
            </Field>
            {!ready ? (
                <p className="text-sm text-muted-foreground">Type a pull request number to read its inline threads.</p>
            ) : threads.isLoading ? (
                <Skeleton className="h-16" />
            ) : threads.isError ? (
                <Notice tone="warn" title="Could not read the review threads">{threads.error.message}</Notice>
            ) : !threads.data ? (
                <p className="text-sm text-muted-foreground">This platform does not expose review threads.</p>
            ) : !threads.data.threads.length ? (
                <p className="text-sm text-muted-foreground">No inline thread on #{pullNumber}.</p>
            ) : (
                <ul className="grid gap-1.5">
                    {threads.data.threads.map((thread) => (
                        <li key={thread.id} className="grid gap-2 rounded-md border px-2.5 py-2 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="outline" className="font-mono font-normal">{thread.path}{thread.line ? `:${thread.line}` : ''}</Badge>
                                <Badge variant={thread.resolved ? 'secondary' : 'destructive'} className="font-normal">{thread.resolved ? 'resolved' : 'open'}</Badge>
                                {thread.outdated ? <span className="text-xs text-muted-foreground">outdated</span> : null}
                                <span className="flex-1" />
                                <Button size="xs" variant="ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ platform: PLATFORM, repositoryFullName: repository, threadId: thread.id, resolved: !thread.resolved })}>
                                    {thread.resolved ? <RotateCcwIcon /> : <CheckCircle2Icon />}{thread.resolved ? 'Reopen' : 'Resolve'}
                                </Button>
                                <Button size="xs" variant="ghost" onClick={() => { setReplying(thread.id); setBody(''); }}><MessageSquareIcon />Reply</Button>
                            </div>
                            <ul className="grid gap-1 border-l ps-2">
                                {thread.comments.map((comment) => (
                                    <li key={comment.id} className="text-xs">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-medium">{comment.author}</span>
                                            {comment.createdAt ? <span className="text-muted-foreground">{relativeTime(comment.createdAt)}</span> : null}
                                            {comment.url ? <a href={comment.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open</a> : null}
                                        </div>
                                        <p className="whitespace-pre-wrap text-muted-foreground">{comment.body}</p>
                                    </li>
                                ))}
                            </ul>
                            {replying === thread.id ? (
                                <div className="flex flex-wrap items-end gap-2">
                                    <Field label="Reply" htmlFor={`thread-reply-${thread.id}`} className="min-w-60 flex-1">
                                        <Textarea id={`thread-reply-${thread.id}`} rows={3} value={body} onChange={(event) => setBody(event.target.value)} />
                                    </Field>
                                    <LoadingButton size="sm" loading={reply.isPending} disabled={!body.trim()} onClick={() => reply.mutate({ platform: PLATFORM, repositoryFullName: repository, threadId: thread.id, body: body.trim() })}>
                                        <SendIcon />Send
                                    </LoadingButton>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            <p className="text-xs text-muted-foreground">Reading threads needs the App&apos;s pull-requests-read permission; replying and resolving need pull-requests-write.</p>
        </section>
    );
}
