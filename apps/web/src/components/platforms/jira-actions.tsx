import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRightIcon, MessageSquareIcon, PlusIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

/** Jira ticket actions: list the workflow's transitions, move the ticket and leave a comment. */
export function JiraActions({ status }: { status: HostStatus }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [number, setNumber] = useState('');
    const [transitionId, setTransitionId] = useState('');
    const [transitionComment, setTransitionComment] = useState('');
    const [comment, setComment] = useState('');
    const [createTitle, setCreateTitle] = useState('');
    const [createBody, setCreateBody] = useState('');
    const [createType, setCreateType] = useState('');
    const [createPriority, setCreatePriority] = useState('');
    const [createLabels, setCreateLabels] = useState('');
    const issueNumber = Number(number);
    const ready = Boolean(scope) && Number.isInteger(issueNumber) && issueNumber > 0;
    const transitions = useQuery({
        ...orpc.codeHost.transitions.queryOptions({ input: { platform: 'jira', repositoryFullName: scope, number: issueNumber || 1 } }),
        enabled: ready,
        staleTime: 15_000,
        retry: false,
    });
    const move = useMutation(
        orpc.codeHost.transitionItem.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'Jira refused the transition');
                else {
                    setTransitionComment('');
                    setTransitionId('');
                    toast.success('Ticket moved');
                    void transitions.refetch();
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const addComment = useMutation(
        orpc.codeHost.addWorkItemComment.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'Jira refused the comment');
                else {
                    toast.success('Comment posted');
                    setComment('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const create = useMutation(
        orpc.codeHost.createIssue.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'Jira refused the ticket');
                else {
                    toast.success(`Ticket ${scope}-${result.number} created`);
                    setCreateTitle('');
                    setCreateBody('');
                    setCreateLabels('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ArrowRightIcon className="size-4" />Ticket actions</CardTitle>
                <CardDescription>Move a ticket through its Jira workflow, or reply on it as the bot.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title="Jira is not connected">Connect the Jira bot account on the Platforms page to read transitions, move tickets and comment.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ArrowRightIcon className="size-4" />Ticket actions</CardTitle>
                <CardDescription>Move a ticket through its Jira workflow, or reply on it as the bot.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="grid gap-2 rounded-md border border-dashed p-2.5">
                    <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><PlusIcon className="size-3.5" />New ticket</h3>
                    <Field label="Summary" htmlFor="jira-create-title">
                        <Input id="jira-create-title" value={createTitle} onChange={(event) => setCreateTitle(event.target.value)} placeholder="Short summary" />
                    </Field>
                    <Textarea aria-label="Description" rows={3} value={createBody} onChange={(event) => setCreateBody(event.target.value)} placeholder="Description (markdown)" />
                    <div className="flex flex-wrap items-end gap-2">
                        <Field label="Type" htmlFor="jira-create-type" hint="Empty = Task (or the project's first type).">
                            <Input id="jira-create-type" className="w-36" value={createType} onChange={(event) => setCreateType(event.target.value)} placeholder="Task" />
                        </Field>
                        <Field label="Priority" htmlFor="jira-create-priority">
                            <select id="jira-create-priority" className="h-9 rounded-md border bg-background px-2 text-sm" value={createPriority} onChange={(event) => setCreatePriority(event.target.value)}>
                                <option value="">Project default</option>
                                <option value="Highest">Highest</option>
                                <option value="High">High</option>
                                <option value="Medium">Medium</option>
                                <option value="Low">Low</option>
                                <option value="Lowest">Lowest</option>
                            </select>
                        </Field>
                        <Field label="Labels" htmlFor="jira-create-labels" hint="Comma-separated.">
                            <Input id="jira-create-labels" className="w-48" value={createLabels} onChange={(event) => setCreateLabels(event.target.value)} placeholder="backend, bug" />
                        </Field>
                        <LoadingButton
                            size="sm"
                            loading={create.isPending}
                            disabled={!scope || !createTitle.trim()}
                            onClick={() =>
                                create.mutate({
                                    platform: 'jira',
                                    repositoryFullName: scope,
                                    title: createTitle.trim(),
                                    body: createBody,
                                    labels: createLabels.split(',').map((label) => label.trim()).filter(Boolean),
                                    ...(createType.trim() ? { type: createType.trim() } : {}),
                                    ...(createPriority ? { priority: createPriority } : {}),
                                })
                            }
                        >
                            <PlusIcon />Create ticket
                        </LoadingButton>
                    </div>
                    {create.data && !create.data.ok ? <Notice tone="err" title="Jira refused the ticket">{create.data.message}</Notice> : null}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-48 flex-1">
                        <SelectField label="Project" value={scope} options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))} onChange={(value) => setScope(String(value))} />
                    </div>
                    <Field label="Ticket number" htmlFor="jira-ticket">
                        <Input id="jira-ticket" className="w-28" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" />
                    </Field>
                </div>
                {!ready ? <p className="text-sm text-muted-foreground">Pick a project and type a ticket number.</p> : transitions.isError ? (
                    <Notice tone="warn" title="Could not read the transitions">{transitions.error.message}</Notice>
                ) : (
                    <div className="grid gap-2 rounded-md border border-dashed p-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary" className="font-normal">{scope}-{issueNumber}</Badge>
                            {transitions.data?.transitions.length ? (
                                <select aria-label="Transition" className="h-8 rounded-md border bg-background px-2 text-sm" value={transitionId} onChange={(event) => setTransitionId(event.target.value)}>
                                    <option value="">Move to…</option>
                                    {(transitions.data?.transitions ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}{entry.to ? ` → ${entry.to}` : ''}</option>)}
                                </select>
                            ) : <span className="text-xs text-muted-foreground">No transition was reported for this ticket; the bot may lack the Transition issues permission.</span>}
                        </div>
                        <Textarea aria-label="Comment with the transition" rows={2} value={transitionComment} onChange={(event) => setTransitionComment(event.target.value)} placeholder="Optional comment posted before the move" />
                        <div>
                            <LoadingButton size="sm" loading={move.isPending} disabled={!transitionId} onClick={() => move.mutate({ platform: 'jira', repositoryFullName: scope, number: issueNumber, transitionId, ...(transitionComment.trim() ? { comment: transitionComment.trim() } : {}) })}>Move</LoadingButton>
                        </div>
                    </div>
                )}
                <div className="grid gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><MessageSquareIcon className="size-3.5" />Comment</h3>
                    <Textarea aria-label="Comment" rows={3} value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Reply as the bot" />
                    <div>
                        <LoadingButton size="sm" loading={addComment.isPending} disabled={!ready || !comment.trim()} onClick={() => addComment.mutate({ platform: 'jira', repositoryFullName: scope, number: issueNumber, body: comment.trim() })}>Post comment</LoadingButton>
                    </div>
                </div>
                <p className="text-xs text-muted-foreground">Moving a ticket needs the Transition issues permission on its project; a refusal is reported above.</p>
            </CardContent>
        </Card>
    );
}
