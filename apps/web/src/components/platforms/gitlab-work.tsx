import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { MessageSquareIcon, PlusIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

/** GitLab issues as the dashboard writes them: create one (with labels) and comment on one. */
export function GitlabWork({ status }: { status: HostStatus }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [labels, setLabels] = useState('');
    const [number, setNumber] = useState('');
    const [comment, setComment] = useState('');
    const issueNumber = Number(number);
    const commentReady = Boolean(scope) && Number.isInteger(issueNumber) && issueNumber > 0;
    const create = useMutation(
        orpc.codeHost.createIssue.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitLab refused the issue');
                else {
                    toast.success(`Issue !${result.number} created`);
                    setTitle('');
                    setBody('');
                    setLabels('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const addComment = useMutation(
        orpc.codeHost.addWorkItemComment.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitLab refused the comment');
                else {
                    toast.success('Comment posted');
                    setComment('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PlusIcon className="size-4" />Issues</CardTitle>
                <CardDescription>Open an issue with labels, or reply on one as the bot.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title="GitLab is not connected">Add the GitLab address and access token on the Platforms page to create issues and comments.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PlusIcon className="size-4" />Issues</CardTitle>
                <CardDescription>Open an issue with labels, or reply on one as the bot. Needs a token with the <code>api</code> scope and Developer or above.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <SelectField label="Project" value={scope} options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))} onChange={(value) => setScope(String(value))} />
                <Field label="Title" htmlFor="gl-issue-title">
                    <Input id="gl-issue-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Short summary" />
                </Field>
                <Field label="Description" htmlFor="gl-issue-body">
                    <Textarea id="gl-issue-body" rows={3} value={body} onChange={(event) => setBody(event.target.value)} />
                </Field>
                <Field label="Labels" htmlFor="gl-issue-labels" hint="Comma-separated. A missing label is created by GitLab.">
                    <Input id="gl-issue-labels" value={labels} onChange={(event) => setLabels(event.target.value)} placeholder="bug, backend" />
                </Field>
                <div>
                    <LoadingButton
                        size="sm"
                        loading={create.isPending}
                        disabled={!scope || !title.trim()}
                        onClick={() =>
                            create.mutate({
                                platform: 'gitlab',
                                repositoryFullName: scope,
                                title: title.trim(),
                                body,
                                labels: labels.split(',').map((label) => label.trim()).filter(Boolean),
                            })
                        }
                    >
                        <PlusIcon />Create issue
                    </LoadingButton>
                </div>
                <div className="grid gap-2 rounded-md border border-dashed p-2.5">
                    <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><MessageSquareIcon className="size-3.5" />Comment</h3>
                    <Field label="Issue number" htmlFor="gl-issue-number">
                        <Input id="gl-issue-number" className="w-32" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="12" />
                    </Field>
                    <Textarea aria-label="Comment" rows={3} value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Reply as the bot" />
                    <div>
                        <LoadingButton
                            size="sm"
                            loading={addComment.isPending}
                            disabled={!commentReady || !comment.trim()}
                            onClick={() => addComment.mutate({ platform: 'gitlab', repositoryFullName: scope, number: issueNumber, body: comment.trim() })}
                        >
                            Post comment
                        </LoadingButton>
                    </div>
                </div>
                {create.data && !create.data.ok ? <Notice tone="err" title="GitLab refused the issue">{create.data.message}</Notice> : null}
            </CardContent>
        </Card>
    );
}
