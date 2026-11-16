import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArchiveIcon, ArchiveRestoreIcon, BrainIcon, CheckIcon, DownloadIcon, FileTextIcon, MergeIcon, PencilIcon, PinIcon, PinOffIcon, PlusIcon, SearchIcon, ThumbsDownIcon, ThumbsUpIcon, Trash2Icon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { ConfirmDialog, EmptyState, ListSkeleton, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { useKnowledgeProjects } from '@/components/knowledge/source-dialog';
import { MemoryDialog } from '@/components/memory/memory-dialog';
import { CleanupPanel, ConflictPanel } from '@/components/memory/curation-panels';
import { client, invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import {
    authorLabel,
    canMerge,
    expiryLabel,
    expiryOf,
    filterMemories,
    memoryKindLabel,
    mergeMemories,
    scopeOptionLabel,
    type ExpiryFilter,
    type MemoryKind,
    type MemoryRecord,
} from '@/lib/memory';

/** Curation of the shared memory: filter, inspect provenance, pin, edit, merge duplicates, delete. */
export function MemoryPanel({ ready, isAdmin }: { ready: boolean; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const projects = useKnowledgeProjects();
    const [archived, setArchived] = useState<'include' | 'only' | 'exclude'>('exclude');
    const [used, setUsed] = useState<'' | 'used' | 'unused'>('');
    const memoriesQuery = useQuery({ ...orpc.orchestrator.memories.queryOptions({ input: { archived, ...(used ? { used } : {}) } }), enabled: ready });
    const memories = useMemo(() => (memoriesQuery.data?.memories ?? []) as MemoryRecord[], [memoriesQuery.data]);

    const [scope, setScope] = useState('');
    const [kind, setKind] = useState('');
    const [query, setQuery] = useState('');
    const [expiry, setExpiry] = useState<ExpiryFilter>('');
    const [dialog, setDialog] = useState<'new' | MemoryRecord | null>(null);
    const [selected, setSelected] = useState<string[]>([]);
    const [merging, setMerging] = useState(false);
    const [promoting, setPromoting] = useState<MemoryRecord | null>(null);
    const [exporting, setExporting] = useState(false);

    const refresh = () => void invalidateRouters(queryClient, 'orchestrator');
    const fail = (error: Error) => toast.error(error.message);
    const update = useMutation(orpc.orchestrator.updateMemory.mutationOptions({ onSuccess: refresh, onError: fail }));
    const remove = useMutation(orpc.orchestrator.removeMemory.mutationOptions({ onSuccess: () => { toast.success('Memory deleted'); refresh(); }, onError: fail }));
    const vote = useMutation(orpc.orchestrator.memoryFeedback.mutationOptions({ onSuccess: refresh, onError: fail }));
    const archive = useMutation(orpc.orchestrator.archiveMemories.mutationOptions({ onSuccess: () => { toast.success('Memory archived'); refresh(); }, onError: fail }));
    const restore = useMutation(orpc.orchestrator.restoreMemories.mutationOptions({ onSuccess: () => { toast.success('Memory restored'); refresh(); }, onError: fail }));

    /** Build the CSV the API returns into a file the browser saves. No server route or media type to add. */
    const exportCsv = async () => {
        setExporting(true);
        try {
            const { filename, csv } = await client.orchestrator.exportMemories({ archived, ...(used ? { used } : {}), ...(scope ? { scope } : {}), ...(kind ? { kind: kind as MemoryKind } : {}) });
            const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            link.click();
            URL.revokeObjectURL(url);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not export the memories');
        } finally {
            setExporting(false);
        }
    };

    const scopeOptions = useMemo(() => {
        const values = new Set<string>(['global', ...projects.map((project) => project.value)]);
        for (const memory of memories) values.add(memory.scope);
        return [...values]
            .sort((a, b) => (a === 'global' ? -1 : b === 'global' ? 1 : scopeOptionLabel(a).localeCompare(scopeOptionLabel(b))))
            .map((value) => ({ value, label: scopeOptionLabel(value) }));
    }, [projects, memories]);

    const visible = filterMemories(memories, { scope, kind, query, expiry });
    const expired = memories.filter((memory) => expiryOf(memory).state === 'expired').length;
    const near = memories.filter((memory) => expiryOf(memory).state === 'near').length;
    const anyExpiry = memories.some((memory) => Boolean(memory.expiresAt));
    const selectedMemories = selected.flatMap((id) => {
        const memory = memories.find((entry) => entry.id === id);
        return memory ? [memory] : [];
    });
    const mergeCheck = selectedMemories.length === 2 ? canMerge(selectedMemories[0]!, selectedMemories[1]!) : null;
    const filtered = Boolean(scope || kind || query.trim() || expiry || used);

    const toggleSelected = (id: string) => {
        setSelected((current) => current.includes(id) ? current.filter((entry) => entry !== id) : current.length >= 2 ? [current[1]!, id] : [...current, id]);
    };
    const clearFilters = () => {
        setScope('');
        setKind('');
        setQuery('');
        setExpiry('');
        setUsed('');
    };
    const copyWithoutExpiry = async (memory: MemoryRecord) => {
        try {
            await memoryCopy(memory);
            toast.success('Expiry cleared');
            refresh();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not clear the expiry');
        }
    };

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                        Shared memory
                        <Badge variant="secondary">{memories.length}</Badge>
                    </CardTitle>
                    <CardDescription>
                        Rules, decisions and traps agents carry between runs. Each is offered when the ticket shares its words, pinned ones first.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4">
                    <form role="search" className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => event.preventDefault()}>
                        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search title, text and tags" aria-label="Search memories" className="flex-1" maxLength={200} />
                        {query ? <Button type="button" variant="ghost" onClick={() => setQuery('')}><XIcon />Clear</Button> : null}
                    </form>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                        <SelectField small label="Scope" value={scope} clearLabel="Every scope" options={scopeOptions} onChange={(next) => setScope(next === '' ? '' : String(next))} />
                        <SelectField small label="Kind" value={kind} clearLabel="Every kind" options={Object.entries({ fact: 'Fact', decision: 'Decision', convention: 'Convention', pitfall: 'Pitfall', howto: 'How-to' }).map(([value, label]) => ({ value, label }))} onChange={(next) => setKind(next === '' ? '' : String(next))} />
                        <SelectField small label="Expiry" value={expiry} clearLabel="Any expiry" options={[{ value: 'near', label: 'Near expiry or expired' }, { value: 'expired', label: 'Already expired' }]} onChange={(next) => setExpiry(next === '' ? '' : (next as ExpiryFilter))} />
                        <SelectField small label="Used" value={used} clearLabel="Any use" options={[{ value: 'used', label: 'Offered to a run' }, { value: 'unused', label: 'Never offered' }]} onChange={(next) => setUsed(next === '' ? '' : (next as 'used' | 'unused'))} />
                        <SelectField small label="Archived" value={archived} options={[{ value: 'exclude', label: 'Hidden' }, { value: 'only', label: 'Only archived' }, { value: 'include', label: 'Show together' }]} onChange={(next) => next && setArchived(next as 'include' | 'only' | 'exclude')} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground" role="status">
                            {filtered ? `${visible.length} of ${memories.length} memories shown` : `${memories.length} memories`}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                            {filtered ? <Button size="sm" variant="ghost" onClick={clearFilters}>Clear filters</Button> : null}
                            <Button size="sm" variant="outline" onClick={() => void exportCsv()} disabled={exporting}><DownloadIcon />{exporting ? 'Exporting…' : 'Export CSV'}</Button>
                            {isAdmin ? <Button size="sm" onClick={() => setDialog('new')}><PlusIcon />Add memory</Button> : null}
                        </div>
                    </div>
                </CardContent>
            </Card>

            {memories.length && !anyExpiry ? (
                <Notice tone="info" title="Expiry dates are not reported by this API">
                    The memory API has no expiry field in its response, so nothing can be shown as expired or near expiry here. Clearing an expiry is still offered
                    for memories that report one: it copies the memory without an expiry and deletes the old entry.
                </Notice>
            ) : null}
            {expired || near ? (
                <Notice tone={expired ? 'warn' : 'info'} title={`${expired} expired · ${near} near expiry`}>
                    Expired memories are no longer offered to runs. <Button size="sm" variant="link" className="h-auto p-0" onClick={() => setExpiry('near')}>Review them</Button>
                </Notice>
            ) : null}

            {selectedMemories.length ? (
                <div className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-card/95 p-3 shadow-sm backdrop-blur">
                    <MergeIcon className="size-4" aria-hidden="true" />
                    <p className="min-w-0 flex-1 text-sm" aria-live="polite">
                        {selectedMemories.length === 2 ? `${selectedMemories[0]!.title} + ${selectedMemories[1]!.title}` : 'Select one more memory to merge'}
                        {mergeCheck && !mergeCheck.ok ? <span className="block text-xs text-muted-foreground">{mergeCheck.reason}</span> : null}
                    </p>
                    <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button>
                    <Button size="sm" disabled={!mergeCheck?.ok} onClick={() => setMerging(true)}><MergeIcon />Merge…</Button>
                </div>
            ) : null}

            {!ready || memoriesQuery.isLoading ? (
                <ListSkeleton rows={4} />
            ) : memoriesQuery.isError ? (
                <Notice tone="err" title="Could not load the memories">
                    {memoriesQuery.error.message}
                    <Button size="sm" variant="outline" className="ml-3" onClick={() => void memoriesQuery.refetch()}>Retry</Button>
                </Notice>
            ) : !memories.length ? (
                <EmptyState
                    icon={<BrainIcon />}
                    title="Nothing remembered yet"
                    action={isAdmin ? <Button onClick={() => setDialog('new')}><PlusIcon />Add the first memory</Button> : undefined}
                >
                    Agents add a few memories per run. Add one yourself for a rule every run should follow, then pin it so it is offered first.
                </EmptyState>
            ) : !visible.length ? (
                <EmptyState icon={<SearchIcon />} title="No memory matches" action={<Button variant="outline" onClick={clearFilters}>Clear filters</Button>}>
                    Try fewer words, another scope or another kind.
                </EmptyState>
            ) : (
                <ul className="grid gap-3">
                    {visible.map((memory) => (
                        <MemoryCard
                            key={memory.id}
                            memory={memory}
                            isAdmin={isAdmin}
                            selected={selected.includes(memory.id)}
                            onSelect={() => toggleSelected(memory.id)}
                            onEdit={() => setDialog(memory)}
                            onPin={() => update.mutate({ id: memory.id, pinned: !memory.pinned })}
                            onDelete={() => remove.mutate({ id: memory.id })}
                            onHelpful={() => vote.mutate({ id: memory.id, vote: 'helpful' })}
                            onHarmful={() => vote.mutate({ id: memory.id, vote: 'harmful' })}
                            onArchive={() => archive.mutate({ ids: [memory.id] })}
                            onRestore={() => restore.mutate({ ids: [memory.id] })}
                            onClearExpiry={() => void copyWithoutExpiry(memory)}
                            onPromote={() => setPromoting(memory)}
                            busy={update.isPending || remove.isPending || vote.isPending || archive.isPending || restore.isPending}
                        />
                    ))}
                </ul>
            )}

            <ConflictPanel ready={ready} isAdmin={isAdmin} />
            <CleanupPanel ready={ready} isAdmin={isAdmin} />

            {dialog ? <MemoryDialog memory={dialog === 'new' ? null : dialog} onClose={() => setDialog(null)} /> : null}
            {promoting ? <PromoteDialog memory={promoting} projects={projects} onClose={() => setPromoting(null)} /> : null}
            {merging && selectedMemories.length === 2 ? (
                <MergeDialog
                    first={selectedMemories[0]!}
                    second={selectedMemories[1]!}
                    onClose={() => setMerging(false)}
                    onMerged={() => {
                        setMerging(false);
                        setSelected([]);
                    }}
                />
            ) : null}
        </div>
    );
}

/** Copy a memory without expiry, then delete the original: the API's update input has no expiry field. */
async function memoryCopy(memory: MemoryRecord): Promise<void> {
    await client.orchestrator.createMemory({
        scope: memory.scope,
        kind: memory.kind as 'fact' | 'decision' | 'convention' | 'pitfall' | 'howto',
        title: memory.title,
        body: memory.body,
        tags: memory.tags,
        pinned: memory.pinned,
    });
    await client.orchestrator.removeMemory({ id: memory.id });
}

function MemoryCard({ memory, isAdmin, selected, onSelect, onEdit, onPin, onDelete, onHelpful, onHarmful, onArchive, onRestore, onClearExpiry, onPromote, busy }: {
    memory: MemoryRecord;
    isAdmin: boolean;
    selected: boolean;
    onSelect: () => void;
    onEdit: () => void;
    onPin: () => void;
    onDelete: () => void;
    onHelpful: () => void;
    onHarmful: () => void;
    onArchive: () => void;
    onRestore: () => void;
    onClearExpiry: () => void;
    onPromote: () => void;
    busy: boolean;
}) {
    const expiry = expiryOf(memory);
    return (
        <li className={`rounded-lg border bg-card p-3 ${memory.pinned ? 'border-primary/40' : ''}`}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                {isAdmin ? (
                    <label className="flex shrink-0 items-center gap-2 pt-0.5 text-xs text-muted-foreground sm:flex-col sm:gap-1">
                        <input
                            type="checkbox"
                            className="size-4 accent-primary"
                            checked={selected}
                            onChange={onSelect}
                            aria-label={`Select “${memory.title}” to merge`}
                        />
                        <span className="sm:[writing-mode:vertical-rl]">merge</span>
                    </label>
                ) : null}
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="secondary">{memoryKindLabel(memory.kind)}</Badge>
                        <h3 className="min-w-0 break-words font-medium">{memory.title}</h3>
                        {memory.pinned ? <StatusBadge tone="info"><PinIcon className="size-3" />Pinned</StatusBadge> : null}
                        {memory.archived ? <StatusBadge tone="warn"><ArchiveIcon className="size-3" />Archived</StatusBadge> : null}
                        {memory.promotedDocId ? <StatusBadge tone="ok"><FileTextIcon className="size-3" />In project notes</StatusBadge> : null}
                        {expiry.state === 'expired' ? <StatusBadge tone="err">{expiryLabel(memory)}</StatusBadge> : null}
                        {expiry.state === 'near' ? <StatusBadge tone="warn">{expiryLabel(memory)}</StatusBadge> : null}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{memory.body}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <code className="break-all">{memory.scope}</code>
                        <span>by {authorLabel(memory.author)}</span>
                        <span>{memory.uses} use{memory.uses === 1 ? '' : 's'}</span>
                        <span className="inline-flex items-center gap-1">
                            <button type="button" className="inline-flex items-center gap-1 rounded px-1 hover:bg-muted disabled:opacity-50" onClick={onHelpful} disabled={busy} aria-label={`Vote “${memory.title}” helpful`} title="Helpful">
                                <ThumbsUpIcon className="size-3" aria-hidden="true" />{memory.helpful ?? 0}
                            </button>
                            <button type="button" className="inline-flex items-center gap-1 rounded px-1 hover:bg-muted disabled:opacity-50" onClick={onHarmful} disabled={busy} aria-label={`Vote “${memory.title}” harmful`} title="Harmful">
                                <ThumbsDownIcon className="size-3" aria-hidden="true" />{memory.harmful ?? 0}
                            </button>
                        </span>
                        <span>updated {relativeTime(memory.updatedAt)}</span>
                        {memory.sourceJobId ? (
                            <Link to="/jobs/$jobId" params={{ jobId: memory.sourceJobId }} className="underline underline-offset-4">
                                from job {memory.sourceJobId.slice(0, 8)}
                            </Link>
                        ) : (
                            <span>added by hand</span>
                        )}
                        {memory.tags.length ? <span className="flex flex-wrap gap-1">{memory.tags.map((tag) => <Badge key={tag} variant="outline">{tag}</Badge>)}</span> : null}
                    </div>
                    {isAdmin ? (
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                            <Button size="sm" variant="ghost" onClick={onPin} disabled={busy}>
                                {memory.pinned ? <PinOffIcon /> : <PinIcon />}{memory.pinned ? 'Unpin' : 'Pin'}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={onEdit} disabled={busy}><PencilIcon />Edit</Button>
                            {memory.archived ? (
                                <Button size="sm" variant="ghost" onClick={onRestore} disabled={busy}><ArchiveRestoreIcon />Restore</Button>
                            ) : (
                                <Button size="sm" variant="ghost" onClick={onArchive} disabled={busy}><ArchiveIcon />Archive</Button>
                            )}
                            {!memory.promotedDocId ? (
                                <Button size="sm" variant="ghost" onClick={onPromote} disabled={busy}><FileTextIcon />Promote to notes</Button>
                            ) : null}
                            {expiry.state !== 'none' ? (
                                <ConfirmDialog
                                    title="Clear this expiry?"
                                    description="The API cannot change an expiry, so this copies the memory without one and deletes the original. The new id and provenance are new."
                                    confirmLabel="Clear expiry"
                                    onConfirm={onClearExpiry}
                                >
                                    <Button size="sm" variant="ghost" disabled={busy}><CheckIcon />Clear expiry</Button>
                                </ConfirmDialog>
                            ) : null}
                            <ConfirmDialog
                                destructive
                                title={`Delete “${memory.title}”?`}
                                description="Runs will no longer be offered this memory. This cannot be undone."
                                confirmLabel="Delete memory"
                                onConfirm={onDelete}
                            >
                                <Button size="sm" variant="ghost" className="text-destructive" disabled={busy}><Trash2Icon />Delete</Button>
                            </ConfirmDialog>
                        </div>
                    ) : null}
                </div>
            </div>
        </li>
    );
}

/** Writes the memory into one project's notes (with where it came from) and marks it promoted. */
function PromoteDialog({ memory, projects, onClose }: { memory: MemoryRecord; projects: Array<{ value: string; label: string }>; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [scope, setScope] = useState(projects[0]?.value ?? '');
    const promote = useMutation(orpc.knowledge.promoteMemory.mutationOptions());

    const submit = async () => {
        try {
            await promote.mutateAsync({ memoryId: memory.id, scope });
            toast.success('Memory promoted to the project notes');
            await invalidateRouters(queryClient, 'orchestrator', 'knowledge');
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not promote the memory');
        }
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !promote.isPending) onClose(); }}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Promote to project notes</DialogTitle>
                    <DialogDescription>
                        Writes “{memory.title}” into the chosen project’s notes with the memory id, kind and author, then marks the memory as promoted. The memory stays in the shared memory.
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3">
                    <SelectField label="Project" value={scope} options={projects} onChange={(next) => setScope(next === '' ? '' : String(next))} placeholder="Choose a project" />
                    {!projects.length ? <Notice tone="warn" title="No project to promote into">Connect a project first: project notes belong to a project.</Notice> : null}
                    <Notice tone="info" title="What gets written">
                        A quote line with the memory’s provenance, then its text. The note is written like any other project note, so it is refused if a page already uses that title.
                    </Notice>
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose} disabled={promote.isPending}>Cancel</Button>
                    <Button onClick={() => void submit()} disabled={!scope || promote.isPending}>{promote.isPending ? 'Promoting…' : 'Promote'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Shows exactly what will be created before both originals are deleted. */
function MergeDialog({ first, second, onClose, onMerged }: { first: MemoryRecord; second: MemoryRecord; onClose: () => void; onMerged: () => void }) {
    const queryClient = useQueryClient();
    const draft = mergeMemories(first, second);
    const [busy, setBusy] = useState(false);
    const create = useMutation(orpc.orchestrator.createMemory.mutationOptions({ onSuccess: () => void invalidateRouters(queryClient, 'orchestrator') }));
    const remove = useMutation(orpc.orchestrator.removeMemory.mutationOptions({ onSuccess: () => void invalidateRouters(queryClient, 'orchestrator') }));

    const confirm = async () => {
        if (!draft) return;
        setBusy(true);
        try {
            await create.mutateAsync({ ...draft, kind: draft.kind as MemoryKind });
            await remove.mutateAsync({ id: first.id });
            await remove.mutateAsync({ id: second.id });
            toast.success('Memories merged');
            onMerged();
        } catch (error) {
            toast.error(`${error instanceof Error ? error.message : 'The merge failed'}. The merged memory may already exist: check the list before retrying.`);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>Merge two memories</DialogTitle>
                    <DialogDescription>
                        One memory is created with the text below, then both originals are deleted. This cannot be undone.
                    </DialogDescription>
                </DialogHeader>
                {draft ? (
                    <div className="grid gap-3 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">{memoryKindLabel(draft.kind)}</Badge>
                            <code className="break-all text-xs">{draft.scope}</code>
                            {draft.pinned ? <StatusBadge tone="info"><PinIcon className="size-3" />Pinned</StatusBadge> : null}
                        </div>
                        <div>
                            <p className="text-xs text-muted-foreground">Title</p>
                            <p className="break-words font-medium">{draft.title}</p>
                        </div>
                        <div>
                            <p className="text-xs text-muted-foreground">Memory</p>
                            <p className="whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3">{draft.body}</p>
                        </div>
                        {draft.tags.length ? (
                            <div>
                                <p className="text-xs text-muted-foreground">Tags</p>
                                <p className="flex flex-wrap gap-1">{draft.tags.map((tag) => <Badge key={tag} variant="outline">{tag}</Badge>)}</p>
                            </div>
                        ) : null}
                        <Notice tone="warn" title="Both originals are deleted">
                            The new memory keeps the longest title, the united text and tags, and a pin from either one. It has no source job.
                        </Notice>
                    </div>
                ) : (
                    <Notice tone="err" title="These memories cannot be merged">They must share one scope.</Notice>
                )}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
                    <Button variant="destructive" onClick={() => void confirm()} disabled={!draft || busy}>
                        {busy ? 'Merging…' : 'Create merged memory and delete both'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
