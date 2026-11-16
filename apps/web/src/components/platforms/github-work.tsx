import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CopyIcon, ListTodoIcon, PlusIcon, SparklesIcon, TagIcon, UserPlusIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

const PLATFORM = 'github';

/** An item's quick actions: one label, one assignee, or the whole triage decision (with a confirmation). */
function TriageRow({ item, repository, labels, people }: { item: { number: number; title: string; url: string; author: string | null; labels: string[]; assignees: string[]; createdAt: string }; repository: string; labels: string[]; people: string[] }) {
    const [label, setLabel] = useState('');
    const [assignee, setAssignee] = useState('');
    const [applying, setApplying] = useState(false);
    const [priority, setPriority] = useState('');
    const [pickedLabels, setPickedLabels] = useState<string[]>([]);
    const [triageAssignee, setTriageAssignee] = useState('');
    const [results, setResults] = useState<Array<{ action: string; target: string; ok: boolean; message: string | null }> | null>(null);
    const [duplicatesOpen, setDuplicatesOpen] = useState(false);
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const refresh = () => void queryClient.invalidateQueries({ queryKey: orpc.codeHost.triageWorkItems.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository } }) });
    const labelAction = useMutation(
        orpc.codeHost.issueLabel.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the label change');
                else toast.success(`Label ${label} added`);
                refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const assignAction = useMutation(
        orpc.codeHost.assignItem.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the assignment');
                else toast.success(`${assignee} assigned`);
                refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const startTriage = useMutation(
        orpc.codeHost.startIssueTriage.mutationOptions({
            onSuccess: (result) => {
                toast.success(result.created ? 'Triage job started' : 'This issue already has a triage job');
                void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const applyTriage = useMutation(
        orpc.codeHost.applyIssueTriage.mutationOptions({
            onSuccess: (result) => {
                setResults(result.results);
                if (result.results.every((entry) => entry.ok)) toast.success('Triage applied');
                else toast.error('Some triage actions were refused');
                refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const findDuplicates = useMutation(
        orpc.codeHost.duplicateIssues.mutationOptions({
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <li className="grid gap-2 rounded-md border px-2.5 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-normal tabular-nums">#{item.number}</Badge>
                <a href={item.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium underline-offset-4 hover:underline">{item.title}</a>
                <span className="text-xs text-muted-foreground">{item.author ?? 'ghost'} · opened {relativeTime(item.createdAt)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
                {item.labels.map((entry) => <Badge key={entry} variant="secondary" className="font-normal">{entry}</Badge>)}
                {item.assignees.length ? <span className="text-xs text-muted-foreground">assigned to {item.assignees.join(', ')}</span> : <span className="text-xs text-muted-foreground">unassigned</span>}
            </div>
            <div className="flex flex-wrap items-end gap-2">
                <select aria-label={`Assignee for #${item.number}`} className="h-8 min-w-36 rounded-md border bg-background px-2 text-xs" value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                    <option value="">Person…</option>
                    {people.map((login) => <option key={login} value={login}>{login}</option>)}
                </select>
                <Button size="xs" variant="outline" disabled={!assignee || assignAction.isPending} onClick={() => assignAction.mutate({ platform: PLATFORM, repositoryFullName: repository, number: item.number, login: assignee, action: 'add' })}><UserPlusIcon />Assign</Button>
                <select aria-label={`Label for #${item.number}`} className="h-8 min-w-36 rounded-md border bg-background px-2 text-xs" value={label} onChange={(event) => setLabel(event.target.value)}>
                    <option value="">Label…</option>
                    {labels.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </select>
                <Button size="xs" variant="outline" disabled={!label || labelAction.isPending} onClick={() => labelAction.mutate({ platform: PLATFORM, repositoryFullName: repository, issueNumber: item.number, label, action: 'add' })}><TagIcon />Add</Button>
                <Button size="xs" disabled={startTriage.isPending} onClick={() => startTriage.mutate({ platform: PLATFORM, repositoryFullName: repository, number: item.number, title: item.title, ...(item.url ? { url: item.url } : {}) })}><SparklesIcon />Triage</Button>
                <Button size="xs" variant="outline" onClick={() => { setApplying(true); setResults(null); setPriority(''); setPickedLabels([]); setTriageAssignee(''); }}>Apply triage…</Button>
                <Button size="xs" variant="ghost" onClick={() => { setDuplicatesOpen(true); findDuplicates.mutate({ platform: PLATFORM, repositoryFullName: repository, title: item.title, number: item.number, limit: 5 }); }}><CopyIcon />Duplicates…</Button>
            </div>
            <Dialog open={applying} onOpenChange={setApplying}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Apply triage to #{item.number}?</DialogTitle>
                        <DialogDescription>
                            {item.title} · these labels, assignee and priority are applied to the issue. Each action reports its own result.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Priority label" htmlFor={`priority-${item.number}`}>
                            <select id={`priority-${item.number}`} className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={priority} onChange={(event) => setPriority(event.target.value)}>
                                <option value="">No priority</option>
                                {labels.filter((entry) => /^priority/i.test(entry)).map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                            </select>
                            <p className="text-xs text-muted-foreground">Only labels already on the repository can be applied; create the missing priority labels there first.</p>
                        </Field>
                        <Field label="Labels" htmlFor={`labels-${item.number}`}>
                            <div id={`labels-${item.number}`} className="grid max-h-40 gap-1 overflow-auto rounded-md border p-2">
                                {labels.map((entry) => (
                                    <label key={entry} className="flex items-center gap-2 text-xs">
                                        <input type="checkbox" checked={pickedLabels.includes(entry)} onChange={(event) => setPickedLabels((current) => (event.target.checked ? [...current, entry] : current.filter((value) => value !== entry)))} />
                                        {entry}
                                    </label>
                                ))}
                            </div>
                        </Field>
                        <Field label="Assignee" htmlFor={`triage-assignee-${item.number}`}>
                            <select id={`triage-assignee-${item.number}`} className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={triageAssignee} onChange={(event) => setTriageAssignee(event.target.value)}>
                                <option value="">Keep the current assignee</option>
                                {people.map((login) => <option key={login} value={login}>{login}</option>)}
                            </select>
                        </Field>
                        {results ? (
                            <ul className="grid gap-1 text-xs">
                                {results.map((entry) => (
                                    <li key={`${entry.action}-${entry.target}`} className="flex items-center gap-2">
                                        <Badge variant={entry.ok ? 'secondary' : 'destructive'} className="font-normal">{entry.ok ? 'ok' : 'refused'}</Badge>
                                        <span className="min-w-0 flex-1 truncate">{entry.action}: {entry.target}</span>
                                        {entry.message ? <span className="text-muted-foreground" title={entry.message}>{entry.message}</span> : null}
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setApplying(false)}>Close</Button>
                        <LoadingButton
                            loading={applyTriage.isPending}
                            disabled={!priority && !pickedLabels.length && !triageAssignee}
                            onClick={() =>
                                applyTriage.mutate({
                                    platform: PLATFORM,
                                    repositoryFullName: repository,
                                    number: item.number,
                                    labels: pickedLabels,
                                    ...(priority ? { priorityLabel: priority } : {}),
                                    ...(triageAssignee ? { assignee: triageAssignee } : {}),
                                })
                            }
                        >
                            Apply triage
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={duplicatesOpen} onOpenChange={setDuplicatesOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Possible duplicates of #{item.number}</DialogTitle>
                        <DialogDescription>Open issues whose title and body overlap this one. Token overlap only: review before closing anything.</DialogDescription>
                    </DialogHeader>
                    {findDuplicates.isPending ? <Skeleton className="h-16" /> : findDuplicates.data?.issues.length ? (
                        <ul className="grid gap-1.5">
                            {findDuplicates.data.issues.map((entry) => (
                                <li key={entry.number} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                    <Badge variant={entry.confidence === 'high' ? 'destructive' : entry.confidence === 'medium' ? 'secondary' : 'outline'} className="font-normal">{entry.confidence} {Math.round(entry.score * 100)}%</Badge>
                                    <a href={entry.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">#{entry.number} {entry.title}</a>
                                    {entry.sharedTerms.length ? <span className="text-xs text-muted-foreground">{entry.sharedTerms.slice(0, 4).join(', ')}</span> : null}
                                </li>
                            ))}
                        </ul>
                    ) : findDuplicates.data ? <p className="text-sm text-muted-foreground">No open issue overlaps this one.</p> : null}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setDuplicatesOpen(false)}>Close</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </li>
    );
}

/** Open issues with their labels, assignee and age, plus one place to open a new one. */
export function GithubTriageWork({ repository }: { repository: string }) {
    const [composing, setComposing] = useState(false);
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [pickedLabels, setPickedLabels] = useState<string[]>([]);
    const [assignee, setAssignee] = useState('');
    const [milestone, setMilestone] = useState('');
    const [created, setCreated] = useState<{ number: number; url: string } | null>(null);
    const queryClient = useQueryClient();
    const items = useQuery({
        ...orpc.codeHost.triageWorkItems.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 30_000,
        retry: false,
    });
    const labels = useQuery({
        ...orpc.codeHost.labels.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const assignable = useQuery({
        ...orpc.codeHost.assignableUsers.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 300_000,
        retry: false,
    });
    const milestones = useQuery({
        ...orpc.codeHost.milestones.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository) && composing,
        staleTime: 60_000,
        retry: false,
    });
    const createIssue = useMutation(
        orpc.codeHost.createIssue.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok || !result.number || !result.url) toast.error(result.message ?? 'GitHub refused the issue');
                else {
                    toast.success(`Issue #${result.number} created`);
                    setCreated({ number: result.number, url: result.url });
                    setTitle('');
                    setBody('');
                    setPickedLabels([]);
                    setAssignee('');
                    setMilestone('');
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.triageWorkItems.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const labelOptions = labels.data?.labels ?? [];
    const people = (assignable.data?.users ?? []).map((user) => user.login);
    return (
        <section className="grid gap-2 lg:col-span-2">
            <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ListTodoIcon className="size-3.5" />Triage work items</h3>
                <Button size="xs" variant="outline" onClick={() => { setComposing(true); setCreated(null); }}><PlusIcon />New issue</Button>
            </div>
            {items.isLoading ? <Skeleton className="h-24" /> : items.isError ? <Notice tone="warn" title="Could not read the open issues">{items.error.message}</Notice> : !items.data ? <p className="text-sm text-muted-foreground">This platform does not expose a triage list.</p> : items.data.items.length ? (
                <ul className="grid gap-1.5">
                    {items.data.items.map((item) => <TriageRow key={item.number} item={item} repository={repository} labels={labelOptions} people={people} />)}
                </ul>
            ) : <p className="text-sm text-muted-foreground">No open issue.</p>}
            <p className="text-xs text-muted-foreground">Triage starts a read-only issue_triage job; applying a triage needs the App&apos;s issues-write permission, and a label missing on the repository is refused per action.</p>
            {labels.isError ? <Notice tone="warn" title="Could not list the repository labels">{labels.error.message}</Notice> : null}
            <Dialog open={composing} onOpenChange={setComposing}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Open an issue</DialogTitle>
                        <DialogDescription>{repository} · the issue is created as the bot.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Title" htmlFor="new-issue-title"><Input id="new-issue-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={300} /></Field>
                        <Field label="Body" htmlFor="new-issue-body"><Textarea id="new-issue-body" rows={6} value={body} onChange={(event) => setBody(event.target.value)} /></Field>
                        <Field label="Labels" htmlFor="new-issue-labels">
                            <div id="new-issue-labels" className="grid max-h-40 gap-1 overflow-auto rounded-md border p-2">
                                {labelOptions.map((entry) => (
                                    <label key={entry} className="flex items-center gap-2 text-xs">
                                        <input type="checkbox" checked={pickedLabels.includes(entry)} onChange={(event) => setPickedLabels((current) => (event.target.checked ? [...current, entry] : current.filter((value) => value !== entry)))} />
                                        {entry}
                                    </label>
                                ))}
                                {!labelOptions.length ? <span className="text-xs text-muted-foreground">No label on this repository.</span> : null}
                            </div>
                        </Field>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <SelectField label="Assignee" value={assignee} options={people.map((login) => ({ value: login, label: login }))} onChange={(value) => setAssignee(value)} clearLabel="Nobody" placeholder="Nobody" />
                            <SelectField
                                label="Milestone"
                                value={milestone}
                                options={(milestones.data?.milestones ?? []).filter((entry) => entry.state === 'open').map((entry) => ({ value: String(entry.number), label: entry.title }))}
                                onChange={(value) => setMilestone(String(value))}
                                clearLabel="No milestone"
                                placeholder="No milestone"
                            />
                        </div>
                        {created ? <Notice tone="ok" title={`Issue #${created.number} created`}><a href={created.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open it on GitHub</a></Notice> : null}
                        {createIssue.data && !createIssue.data.ok ? <Notice tone="err" title="GitHub refused the issue">{createIssue.data.message}</Notice> : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setComposing(false)}>Close</Button>
                        <LoadingButton
                            loading={createIssue.isPending}
                            disabled={!title.trim()}
                            onClick={() =>
                                createIssue.mutate({
                                    platform: PLATFORM,
                                    repositoryFullName: repository,
                                    title: title.trim(),
                                    body,
                                    labels: pickedLabels,
                                    ...(assignee ? { assignee } : {}),
                                    ...(milestone ? { milestone: Number(milestone) } : {}),
                                })
                            }
                        >
                            Create issue
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </section>
    );
}
