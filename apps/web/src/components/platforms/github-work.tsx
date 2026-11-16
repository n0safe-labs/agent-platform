import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowDownIcon, ArrowUpIcon, ClockIcon, CopyIcon, GitMergeIcon, GitPullRequestIcon, ListTodoIcon, PlayIcon, PlusIcon, SparklesIcon, TagIcon, UserPlusIcon, XIcon } from 'lucide-react';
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

/** What a succeeded triage job suggested, parsed from its strict block. */
type TriageSuggestion = { number: number; jobId: string; priority: 'P0' | 'P1' | 'P2' | 'P3'; labels: string[]; assignee: string | null; rationale: string; resultAt: string };
type BulkTriageResult = { number: number; jobId: string | null; created: boolean; skipped: boolean; reason: string | null };
type LifecycleStage = { id: 'triage' | 'assigned' | 'job' | 'pull_request' | 'merged'; label: string; state: 'done' | 'active' | 'pending' };

/** The read-only triage -> merged strip: filled stages are done, the pulsing one is running. */
function LifecycleStrip({ stages }: { stages?: LifecycleStage[] }) {
    if (!stages?.length) return null;
    return (
        <div className="flex flex-wrap items-center gap-1" aria-label="Issue lifecycle">
            {stages.map((stage, index) => (
                <Fragment key={stage.id}>
                    <Badge
                        variant={stage.state === 'done' ? 'secondary' : stage.state === 'active' ? 'default' : 'outline'}
                        className={`font-normal ${stage.state === 'pending' ? 'text-muted-foreground' : ''}`}
                        title={stage.state}
                    >
                        {stage.label}
                    </Badge>
                    {index < stages.length - 1 ? <span className="text-[10px] text-muted-foreground">→</span> : null}
                </Fragment>
            ))}
        </div>
    );
}

/** An item's quick actions: one label, one assignee, or the whole triage decision (with a confirmation). */
function TriageRow({
    item,
    repository,
    labels,
    people,
    suggestion,
    selected,
    onToggle,
    stages,
}: {
    item: { number: number; title: string; url: string; author: string | null; labels: string[]; assignees: string[]; createdAt: string };
    repository: string;
    labels: string[];
    people: string[];
    suggestion?: TriageSuggestion;
    selected: boolean;
    onToggle: (number: number, checked: boolean) => void;
    stages?: LifecycleStage[];
}) {
    const [label, setLabel] = useState('');
    const [assignee, setAssignee] = useState('');
    const [applying, setApplying] = useState(false);
    const [priority, setPriority] = useState('');
    const [pickedLabels, setPickedLabels] = useState<string[]>([]);
    const [triageAssignee, setTriageAssignee] = useState('');
    const [results, setResults] = useState<Array<{ action: string; target: string; ok: boolean; message: string | null }> | null>(null);
    const [duplicatesOpen, setDuplicatesOpen] = useState(false);
    const [applyingSuggested, setApplyingSuggested] = useState(false);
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
                <input
                    type="checkbox"
                    aria-label={`Select #${item.number} for bulk triage`}
                    checked={selected}
                    onChange={(event) => onToggle(item.number, event.target.checked)}
                />
                <Badge variant="outline" className="font-normal tabular-nums">#{item.number}</Badge>
                <a href={item.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium underline-offset-4 hover:underline">{item.title}</a>
                <span className="text-xs text-muted-foreground">{item.author ?? 'ghost'} · opened {relativeTime(item.createdAt)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
                {item.labels.map((entry) => <Badge key={entry} variant="secondary" className="font-normal">{entry}</Badge>)}
                {item.assignees.length ? <span className="text-xs text-muted-foreground">assigned to {item.assignees.join(', ')}</span> : <span className="text-xs text-muted-foreground">unassigned</span>}
            </div>
            <LifecycleStrip stages={stages} />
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
                {suggestion ? <Button size="xs" variant="secondary" onClick={() => setApplyingSuggested(true)}><SparklesIcon />Apply suggested triage…</Button> : null}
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
            <Dialog open={applyingSuggested} onOpenChange={setApplyingSuggested}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Apply the suggested triage to #{item.number}?</DialogTitle>
                        <DialogDescription>{suggestion?.rationale ?? 'The triage job suggested a priority, labels and an assignee.'}</DialogDescription>
                    </DialogHeader>
                    {suggestion ? (
                        <ul className="grid gap-1 text-xs">
                            <li><span className="text-muted-foreground">Priority:</span> {suggestion.priority}</li>
                            <li><span className="text-muted-foreground">Labels:</span> {suggestion.labels.length ? suggestion.labels.join(', ') : 'none'}</li>
                            <li><span className="text-muted-foreground">Assignee:</span> {suggestion.assignee ?? 'none'}</li>
                            <li className="text-muted-foreground">Suggested by job {suggestion.jobId.slice(0, 8)} · {relativeTime(suggestion.resultAt)}. Applying needs the App&apos;s issues-write permission; a label missing on the repository is refused per action.</li>
                        </ul>
                    ) : null}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setApplyingSuggested(false)}>Cancel</Button>
                        <LoadingButton
                            loading={applyTriage.isPending}
                            disabled={!suggestion}
                            onClick={() => {
                                if (!suggestion) return;
                                setApplyingSuggested(false);
                                applyTriage.mutate({
                                    platform: PLATFORM,
                                    repositoryFullName: repository,
                                    number: item.number,
                                    labels: suggestion.labels,
                                    priorityLabel: suggestion.priority,
                                    ...(suggestion.assignee ? { assignee: suggestion.assignee } : {}),
                                });
                            }}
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
    const [selected, setSelected] = useState<number[]>([]);
    const [bulkOpen, setBulkOpen] = useState(false);
    const [bulkResults, setBulkResults] = useState<BulkTriageResult[] | null>(null);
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
    const suggestions = useQuery({
        ...orpc.codeHost.triageSuggestions.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 30_000,
        retry: false,
    });
    const milestones = useQuery({
        ...orpc.codeHost.milestones.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository) && composing,
        staleTime: 60_000,
        retry: false,
    });
    const lifecycle = useQuery({
        ...orpc.codeHost.lifecycle.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository, limit: 50 } }),
        enabled: Boolean(repository),
        staleTime: 30_000,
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
    const suggestionByIssue = new Map((suggestions.data?.suggestions ?? []).map((entry) => [entry.number, entry]));
    const lifecycleByIssue = new Map((lifecycle.data?.items ?? []).filter((entry) => entry.kind === 'issue').map((entry) => [entry.number, entry.stages]));
    const toggleSelected = (number: number, checked: boolean) => setSelected((current) => (checked ? [...current, number] : current.filter((value) => value !== number)));
    const selectedItems = (items.data?.items ?? []).filter((item) => selected.includes(item.number));
    const bulkTriage = useMutation(
        orpc.codeHost.bulkTriageIssues.mutationOptions({
            onSuccess: (result) => {
                setBulkResults(result.results);
                const started = result.results.filter((entry) => entry.created).length;
                const skipped = result.results.filter((entry) => entry.skipped).length;
                const failed = result.results.filter((entry) => !entry.created && !entry.skipped).length;
                if (failed) toast.error(`${started} started, ${skipped} skipped, ${failed} failed`);
                else toast.success(`${started} started${skipped ? `, ${skipped} already triaged` : ''}`);
                setSelected([]);
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.triageSuggestions.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <section className="grid gap-2 lg:col-span-2">
            <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ListTodoIcon className="size-3.5" />Triage work items</h3>
                <div className="flex items-center gap-1.5">
                    {items.data?.items.length ? (
                        <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setSelected(selected.length === items.data!.items.length ? [] : items.data!.items.map((item) => item.number))}
                        >
                            {selected.length === items.data.items.length ? 'Clear selection' : 'Select all'}
                        </Button>
                    ) : null}
                    <Button size="xs" disabled={!selected.length} onClick={() => { setBulkResults(null); setBulkOpen(true); }}><SparklesIcon />Triage selected ({selected.length})…</Button>
                    <Button size="xs" variant="outline" onClick={() => { setComposing(true); setCreated(null); }}><PlusIcon />New issue</Button>
                </div>
            </div>
            {items.isLoading ? <Skeleton className="h-24" /> : items.isError ? <Notice tone="warn" title="Could not read the open issues">{items.error.message}</Notice> : !items.data ? <p className="text-sm text-muted-foreground">This platform does not expose a triage list.</p> : items.data.items.length ? (
                <ul className="grid gap-1.5">
                    {items.data.items.map((item) => (
                        <TriageRow
                            key={item.number}
                            item={item}
                            repository={repository}
                            labels={labelOptions}
                            people={people}
                            suggestion={suggestionByIssue.get(item.number)}
                            selected={selected.includes(item.number)}
                            onToggle={toggleSelected}
                            stages={lifecycleByIssue.get(item.number)}
                        />
                    ))}
                </ul>
            ) : <p className="text-sm text-muted-foreground">No open issue.</p>}
            <p className="text-xs text-muted-foreground">Triage starts a read-only issue_triage job; applying a triage needs the App&apos;s issues-write permission, and a label missing on the repository is refused per action.</p>
            {labels.isError ? <Notice tone="warn" title="Could not list the repository labels">{labels.error.message}</Notice> : null}
            {suggestions.isError ? <Notice tone="warn" title="Could not read the triage suggestions">{suggestions.error.message}</Notice> : null}
            <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Triage {selectedItems.length} issue{selectedItems.length === 1 ? '' : 's'}?</DialogTitle>
                        <DialogDescription>
                            One read-only issue_triage job per issue, started one after another. An issue whose current revision was already triaged is skipped.
                        </DialogDescription>
                    </DialogHeader>
                    <ul className="grid max-h-56 gap-1 overflow-auto text-xs">
                        {selectedItems.map((item) => <li key={item.number} className="truncate">#{item.number} {item.title}</li>)}
                    </ul>
                    {bulkResults ? (
                        <ul className="grid max-h-56 gap-1 overflow-auto text-xs">
                            {bulkResults.map((entry) => (
                                <li key={entry.number} className="flex flex-wrap items-center gap-2">
                                    <Badge variant={entry.created ? 'secondary' : entry.skipped ? 'outline' : 'destructive'} className="font-normal">
                                        {entry.created ? 'started' : entry.skipped ? 'skipped' : 'failed'}
                                    </Badge>
                                    <span className="min-w-0 flex-1 truncate">#{entry.number}{entry.reason ? ` · ${entry.reason}` : ''}</span>
                                    {entry.jobId ? <Link to="/jobs/$jobId" params={{ jobId: entry.jobId }} className="underline underline-offset-4">Open job</Link> : null}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setBulkOpen(false)}>Close</Button>
                        <LoadingButton
                            loading={bulkTriage.isPending}
                            disabled={!selectedItems.length}
                            onClick={() =>
                                bulkTriage.mutate({
                                    platform: PLATFORM,
                                    repositoryFullName: repository,
                                    issues: selectedItems.map((item) => ({ number: item.number, title: item.title, url: item.url, updatedAt: item.updatedAt })),
                                })
                            }
                        >
                            Start {selectedItems.length} triage job{selectedItems.length === 1 ? '' : 's'}
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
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

/** Merge queue: one head per tick, merged only when the host says it can and the checks are green. */
function MergeQueuePanel({ repository }: { repository: string }) {
    const [candidate, setCandidate] = useState('');
    const queryClient = useQueryClient();
    const queue = useQuery({
        ...orpc.codeHost.mergeQueue.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 15_000,
        retry: false,
    });
    const refresh = () => void queryClient.invalidateQueries({ queryKey: orpc.codeHost.mergeQueue.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository } }) });
    const update = useMutation(
        orpc.codeHost.updateMergeQueue.mutationOptions({
            onSuccess: () => refresh(),
            onError: (error) => toast.error(error.message),
        }),
    );
    const entries = queue.data?.entries ?? [];
    const number = Number(candidate);
    const statusVariant = (status: string) => (status === 'ready' ? 'secondary' : status === 'conflict' || status === 'checks_failing' ? 'destructive' : 'outline');
    return (
        <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><GitMergeIcon className="size-3.5" />Merge queue</h3>
            <div className="flex flex-wrap items-end gap-2">
                <Input aria-label="Pull request number to queue" className="h-8 w-32" inputMode="numeric" placeholder="PR number" value={candidate} onChange={(event) => setCandidate(event.target.value.replace(/\D/g, ''))} />
                <Button size="xs" variant="outline" disabled={!Number.isInteger(number) || number <= 0 || update.isPending} onClick={() => update.mutate({ platform: PLATFORM, repositoryFullName: repository, action: 'add', number })}>
                    <PlusIcon />Add
                </Button>
            </div>
            {queue.isLoading ? <Skeleton className="h-16" /> : queue.isError ? <Notice tone="warn" title="Could not read the merge queue">{queue.error.message}</Notice> : entries.length ? (
                <ol className="grid gap-1.5">
                    {entries.map((entry) => (
                        <li key={entry.number} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 text-sm">
                            <Badge variant="outline" className="font-normal tabular-nums">{entry.position + 1}</Badge>
                            <span className="min-w-0 flex-1 truncate">
                                {entry.url ? <a href={entry.url} target="_blank" rel="noreferrer" className="font-medium underline-offset-4 hover:underline">#{entry.number} {entry.title ?? ''}</a> : <span className="font-medium">#{entry.number}</span>}
                            </span>
                            <Badge variant={statusVariant(entry.status)} className="font-normal">{entry.status}</Badge>
                            <Button size="xs" variant="ghost" aria-label={`Move #${entry.number} up`} disabled={entry.position === 0 || update.isPending} onClick={() => update.mutate({ platform: PLATFORM, repositoryFullName: repository, action: 'move', number: entry.number, toIndex: entry.position - 1 })}>
                                <ArrowUpIcon />
                            </Button>
                            <Button size="xs" variant="ghost" aria-label={`Move #${entry.number} down`} disabled={entry.position === entries.length - 1 || update.isPending} onClick={() => update.mutate({ platform: PLATFORM, repositoryFullName: repository, action: 'move', number: entry.number, toIndex: entry.position + 1 })}>
                                <ArrowDownIcon />
                            </Button>
                            <Button size="xs" variant="ghost" aria-label={`Remove #${entry.number} from the queue`} disabled={update.isPending} onClick={() => update.mutate({ platform: PLATFORM, repositoryFullName: repository, action: 'remove', number: entry.number })}>
                                <XIcon />
                            </Button>
                        </li>
                    ))}
                </ol>
            ) : <p className="text-sm text-muted-foreground">The queue is empty. Add the pull request numbers you want merged in order.</p>}
            <p className="text-xs text-muted-foreground">Only the head pull request is considered; it merges when it can and its checks are green. A conflict or a failed check stops the queue there. At most 20 entries; changes are audited and need an administrator.</p>
        </section>
    );
}

/** Pull requests whose newest review is older than the SLA. */
function ReviewSlaPanel({ repository }: { repository: string }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const sla = useQuery({
        ...orpc.codeHost.reviewSla.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 30_000,
        retry: false,
    });
    const reviewNow = useMutation(
        orpc.codeHost.reviewPullRequestNow.mutationOptions({
            onSuccess: (result) => {
                toast.success(result.created ? 'Review job started' : 'This head commit already has a review job');
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.reviewSla.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository } }) });
                void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const overdue = (sla.data?.reviews ?? []).filter((row) => row.overdue);
    return (
        <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ClockIcon className="size-3.5" />Review SLA</h3>
            {sla.isLoading ? <Skeleton className="h-12" /> : sla.isError ? <Notice tone="warn" title="Could not read the review SLA">{sla.error.message}</Notice> : overdue.length ? (
                <ul className="grid gap-1.5">
                    {overdue.map((row) => (
                        <li key={row.number} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 text-sm">
                            <Badge variant="outline" className="font-normal tabular-nums">#{row.number}</Badge>
                            <span className="min-w-0 flex-1 truncate">{row.url ? <a href={row.url} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">{row.title}</a> : row.title}</span>
                            <span className="text-xs text-muted-foreground">{row.ageHours}h old · threshold {sla.data?.thresholdHours ?? 24}h</span>
                            <Button
                                size="xs"
                                disabled={reviewNow.isPending}
                                onClick={() => reviewNow.mutate({ platform: PLATFORM, repositoryFullName: repository, number: row.number })}
                            >
                                <PlayIcon />Re-review now
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : <p className="text-sm text-muted-foreground">No open pull request is past its review SLA.</p>}
            <p className="text-xs text-muted-foreground">Age is the newest code_reviewer job per pull request. Re-review starts one job per head commit; the threshold is the project&apos;s review SLA setting.</p>
        </section>
    );
}

/** Open pull requests, each with one click to start a code_reviewer job for its current head commit. */
export function GithubPullRequests({ repository }: { repository: string }) {
    const navigate = useNavigate();
    const pulls = useQuery({
        ...orpc.codeHost.workItems.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository, kind: 'pull_request' } }),
        enabled: Boolean(repository),
        staleTime: 30_000,
        retry: false,
    });
    const lifecycle = useQuery({
        ...orpc.codeHost.lifecycle.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository, limit: 50 } }),
        enabled: Boolean(repository),
        staleTime: 30_000,
        retry: false,
    });
    const startReview = useMutation(
        orpc.codeHost.reviewPullRequestNow.mutationOptions({
            onSuccess: (result) => {
                toast.success(result.created ? 'Review job started' : 'This head commit already has a review job');
                void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const resolveConflicts = useMutation(
        orpc.codeHost.resolveConflicts.mutationOptions({
            onSuccess: (result) => {
                if (!result.jobId) toast.info(result.message ?? 'This pull request has no conflict');
                else {
                    toast.success(result.created ? 'Conflict resolution job started' : 'This head commit already has a conflict job');
                    void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } });
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const lifecycleByPull = new Map((lifecycle.data?.items ?? []).filter((entry) => entry.kind === 'pull_request').map((entry) => [entry.number, entry.stages]));
    return (
        <section className="grid gap-2 lg:col-span-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><GitPullRequestIcon className="size-3.5" />Pull requests</h3>
            {pulls.isLoading ? <Skeleton className="h-16" /> : pulls.isError ? <Notice tone="warn" title="Could not read the open pull requests">{pulls.error.message}</Notice> : !pulls.data ? <p className="text-sm text-muted-foreground">This platform does not expose a pull request list.</p> : pulls.data.items.length ? (
                <ul className="grid gap-1.5">
                    {pulls.data.items.map((pull) => (
                        <li key={pull.number} className="grid gap-2 rounded-md border px-2.5 py-2 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="outline" className="font-normal tabular-nums">#{pull.number}</Badge>
                                <a href={pull.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium underline-offset-4 hover:underline">{pull.title}</a>
                                <span className="text-xs text-muted-foreground">{pull.author ?? 'ghost'} · {relativeTime(pull.updatedAt)}</span>
                                <Button
                                    size="xs"
                                    disabled={startReview.isPending}
                                    onClick={() => startReview.mutate({ platform: PLATFORM, repositoryFullName: repository, number: pull.number, title: pull.title, ...(pull.url ? { url: pull.url } : {}) })}
                                >
                                    <PlayIcon />Review now
                                </Button>
                                <Button
                                    size="xs"
                                    variant="outline"
                                    disabled={resolveConflicts.isPending}
                                    onClick={() => resolveConflicts.mutate({ platform: PLATFORM, repositoryFullName: repository, number: pull.number, title: pull.title, ...(pull.url ? { url: pull.url } : {}) })}
                                >
                                    <GitMergeIcon />Resolve conflicts
                                </Button>
                            </div>
                            <LifecycleStrip stages={lifecycleByPull.get(pull.number)} />
                        </li>
                    ))}
                </ul>
            ) : <p className="text-sm text-muted-foreground">No open pull request.</p>}
            <p className="text-xs text-muted-foreground">Review now starts a read-only code_reviewer job, deduplicated per repository, pull request and head commit: a new push starts one new review. Resolve conflicts does the same for the head commit while GitHub reports a conflict.</p>
            <div className="grid gap-4 lg:grid-cols-2">
                <MergeQueuePanel repository={repository} />
                <ReviewSlaPanel repository={repository} />
            </div>
        </section>
    );
}
