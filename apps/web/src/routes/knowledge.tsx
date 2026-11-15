import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import { BookOpenIcon, ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, PencilIcon, PlusIcon, RefreshCwIcon, SearchIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, Field, ListSkeleton, LoadingButton, Notice, PageHeader, Spinner, StatusBadge, SwitchField, TextField, toast } from '@/components/app/kit';
import { ProjectNotes } from '@/components/knowledge/project-notes';
import { SourceDialog, useKnowledgeProjects, type KnowledgePlugin, type KnowledgeSource } from '@/components/knowledge/source-dialog';
import { ContextPanel } from '@/components/memory/context-panel';
import { MemoryPanel } from '@/components/memory/memory-panel';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';
import { groupByScope, intervalLabel, isGlobalScope, scopeLabel, scopePlatform, sizeLabel, sourceKindLabel } from '@/lib/knowledge';

export const Route = createFileRoute('/knowledge')({
    head: () => ({ meta: [{ title: 'Knowledge · Agent Platform' }] }),
    component: KnowledgePage,
});

function KnowledgePage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth(mounted);
    const ready = mounted && isMember;
    const overview = useQuery({
        ...orpc.knowledge.overview.queryOptions({ input: {} }),
        enabled: ready,
        // Poll only while something is being read.
        refetchInterval: (query) => (query.state.data?.sources.some((source) => source.status === 'syncing') ? 5000 : false),
    });
    const projects = useKnowledgeProjects();
    const [dialog, setDialog] = useState<'new' | KnowledgeSource | null>(null);
    const [tab, setTab] = useState('sources');

    const sources = overview.data?.sources ?? [];
    const plugins = overview.data?.plugins ?? [];
    const groups = groupByScope(sources);

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Knowledge"
                description="Pages agents can search before they answer, what the platform remembers between runs, and what a project's context is made of."
                actions={isAdmin && tab === 'sources' ? <Button onClick={() => setDialog('new')}><PlusIcon />Add a source</Button> : null}
            />
            <Tabs value={tab} onValueChange={setTab}>
                <TabsList>
                    <TabsTrigger value="sources">Sources</TabsTrigger>
                    <TabsTrigger value="notes">Project notes</TabsTrigger>
                    <TabsTrigger value="memory">Memory</TabsTrigger>
                    <TabsTrigger value="context">Context</TabsTrigger>
                </TabsList>
                <TabsContent value="sources" className="grid gap-6">
                    <TrySearch ready={ready} />
                    {!ready || overview.isLoading ? (
                        <ListSkeleton rows={3} />
                    ) : overview.isError ? (
                        <Notice tone="err" title="Could not load the knowledge sources">
                            {overview.error.message}
                            <Button size="sm" variant="outline" className="ml-3" onClick={() => void overview.refetch()}>Retry</Button>
                        </Notice>
                    ) : !sources.length ? (
                        <EmptyState icon={<BookOpenIcon />} title="No knowledge yet" action={isAdmin ? <Button onClick={() => setDialog('new')}><PlusIcon />Add the first source</Button> : undefined}>
                            Write a few pages by hand, point at your documentation website, or connect a wiki with a plugin. Agents then search it while they work.
                        </EmptyState>
                    ) : (
                        groups.map((group) => (
                            <section key={group.scope} className="grid gap-3">
                                <div className="flex flex-wrap items-baseline gap-2">
                                    <h2 className="text-lg font-semibold tracking-tight">{scopeLabel(group.scope)}</h2>
                                    <span className="text-xs text-muted-foreground">{isGlobalScope(group.scope) ? 'Every project can read these' : `Project on ${scopePlatform(group.scope) ?? 'a platform'}`}</span>
                                </div>
                                <div className="grid gap-4 xl:grid-cols-2">
                                    {group.sources.map((source) => <SourceCard key={source.id} source={source} plugins={plugins} isAdmin={isAdmin} onEdit={() => setDialog(source)} />)}
                                </div>
                            </section>
                        ))
                    )}
                    {ready && !overview.isLoading && !plugins.some((plugin) => plugin.enabled) ? (
                        <Notice tone="info" title="No knowledge plugin is on">
                            Plugins connect a wiki or an archive as a source. Install or turn one on under <Link to="/plugins" className="underline underline-offset-4">Integrations</Link>.
                        </Notice>
                    ) : null}
                </TabsContent>
                <TabsContent value="notes">
                    <ProjectNotes ready={ready} isAdmin={isAdmin} />
                </TabsContent>
                <TabsContent value="memory">
                    <MemoryPanel ready={ready} isAdmin={isAdmin} />
                </TabsContent>
                <TabsContent value="context">
                    <ContextPanel ready={ready} />
                </TabsContent>
            </Tabs>
            {dialog ? <SourceDialog source={dialog === 'new' ? null : dialog} plugins={plugins} projects={projects} onClose={() => setDialog(null)} /> : null}
        </div>
    );
}

/** Ask the way an agent would, to see whether a source answers. */
function TrySearch({ ready }: { ready: boolean }) {
    const [query, setQuery] = useState('');
    const search = useMutation(orpc.knowledge.search.mutationOptions({ onError: (error) => toast.error(error.message) }));
    const run = () => {
        if (query.trim()) search.mutate({ query: query.trim(), limit: 8 });
    };
    return (
        <Card>
            <CardHeader>
                <CardTitle>Try a search</CardTitle>
                <CardDescription>The same search an agent runs. Use it to check that a source finds what you expect.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); run(); }} role="search">
                    <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="How do we deploy to staging?" maxLength={500} aria-label="Search the knowledge" className="flex-1" />
                    <LoadingButton type="submit" disabled={!ready || !query.trim()} loading={search.isPending}><SearchIcon />Search</LoadingButton>
                </form>
                {search.data ? (
                    search.data.hits.length ? (
                        <ul className="grid gap-3">
                            {search.data.hits.map((hit) => (
                                <li key={`${hit.sourceId}:${hit.uri}`} className="grid gap-1 rounded-md border p-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                        {hit.url ? (
                                            <a href={hit.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline">{hit.title}<ExternalLinkIcon className="size-3" /></a>
                                        ) : (
                                            <span className="font-medium">{hit.title}</span>
                                        )}
                                        <Badge variant="secondary">{hit.sourceName}</Badge>
                                        <span className="text-xs text-muted-foreground">{Math.round(hit.score * 100)}% match</span>
                                    </div>
                                    <p className="line-clamp-4 text-sm text-muted-foreground">{hit.snippet}</p>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="text-sm text-muted-foreground">Nothing found. Try other words, or check that the source has finished reading.</p>
                    )
                ) : null}
            </CardContent>
        </Card>
    );
}

function SourceCard({ source, plugins, isAdmin, onEdit }: { source: KnowledgeSource; plugins: KnowledgePlugin[]; isAdmin: boolean; onEdit: () => void }) {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const refresh = () => void invalidateRouters(queryClient, 'knowledge');
    const fail = (error: Error) => toast.error(error.message);
    const toggle = useMutation(orpc.knowledge.updateSource.mutationOptions({ onSuccess: refresh, onError: fail }));
    const sync = useMutation(orpc.knowledge.syncSource.mutationOptions({ onSuccess: () => { toast.success('Reading started'); refresh(); }, onError: fail }));
    const remove = useMutation(orpc.knowledge.removeSource.mutationOptions({ onSuccess: () => { toast.success('Source removed'); refresh(); }, onError: fail }));
    const pluginName = source.plugin ? (plugins.find((plugin) => plugin.id === source.plugin)?.name ?? source.plugin) : null;
    const syncing = source.status === 'syncing';

    return (
        <Card className={source.enabled ? undefined : 'opacity-70'}>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words">{source.name}</span>
                    <Badge variant="outline">{sourceKindLabel(source.kind, pluginName)}</Badge>
                    {source.kind === 'plugin' ? <Badge variant="secondary">{source.live ? 'Live lookup' : 'Indexed copy'}</Badge> : null}
                    {syncing ? <StatusBadge tone="info" pulse><Spinner className="size-3" />Syncing</StatusBadge> : source.status === 'error' ? <StatusBadge tone="err">Error</StatusBadge> : <StatusBadge tone="ok">Idle</StatusBadge>}
                </CardTitle>
                <CardAction>
                    <SwitchField checked={source.enabled} disabled={!isAdmin || toggle.isPending} title={`Enabled: ${source.name}`} label="On" onChange={(enabled) => toggle.mutate({ id: source.id, enabled })} />
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-4">
                {source.status === 'error' && source.error ? <Notice tone="err" title="The last read failed">{source.error}</Notice> : null}
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
                    <Metric label="Pages" value={source.docCount} />
                    <Metric label="Chunks" value={source.live ? '—' : source.chunkCount} />
                    <Metric label="Last read" value={source.live ? 'Not copied' : relativeTime(source.lastSyncAt)} />
                    <Metric label="Refresh" value={source.kind === 'text' || source.live ? '—' : intervalLabel(source.intervalHours)} />
                </dl>
                <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
                        {open ? <ChevronDownIcon /> : <ChevronRightIcon />}Pages
                    </Button>
                    {isAdmin ? (
                        <>
                            {source.kind !== 'text' ? <LoadingButton size="sm" variant="outline" disabled={syncing} loading={sync.isPending} onClick={() => sync.mutate({ id: source.id })}><RefreshCwIcon />Sync now</LoadingButton> : null}
                            <Button size="sm" variant="outline" onClick={onEdit}><PencilIcon />Edit</Button>
                            <ConfirmDialog destructive title={`Delete “${source.name}”?`} description="The source and everything read from it are removed. Agents can no longer find these pages. This cannot be undone." confirmLabel="Delete source" onConfirm={() => remove.mutate({ id: source.id })}>
                                <Button size="sm" variant="outline" className="text-destructive" disabled={remove.isPending}><Trash2Icon />Delete</Button>
                            </ConfirmDialog>
                        </>
                    ) : null}
                </div>
                {open ? <Pages source={source} isAdmin={isAdmin} /> : null}
            </CardContent>
        </Card>
    );
}

function Metric({ label, value }: { label: string; value: string | number }) {
    return (
        <div>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
        </div>
    );
}

function Pages({ source, isAdmin }: { source: KnowledgeSource; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const docs = useQuery({ ...orpc.knowledge.docs.queryOptions({ input: { sourceId: source.id, limit: 100 } }), refetchInterval: source.status === 'syncing' ? 5000 : false });
    const removeDoc = useMutation(orpc.knowledge.removeDoc.mutationOptions({ onSuccess: () => void invalidateRouters(queryClient, 'knowledge'), onError: (error) => toast.error(error.message) }));
    const list = docs.data?.docs ?? [];
    return (
        <div className="grid gap-3 border-t pt-3">
            {docs.isLoading ? (
                <ListSkeleton rows={2} />
            ) : docs.isError ? (
                <Notice tone="err" title="Could not load the pages">{docs.error.message}</Notice>
            ) : !list.length ? (
                <p className="text-sm text-muted-foreground">{source.live ? 'This source is searched live, so no pages are kept here.' : 'No pages yet.'}</p>
            ) : (
                <ul className="grid divide-y rounded-md border">
                    {list.map((doc) => (
                        <li key={doc.id} className="flex items-center gap-3 p-2.5 text-sm">
                            <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">{doc.title}</div>
                                <div className="truncate text-xs text-muted-foreground">
                                    {doc.url ? <a href={doc.url} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">{doc.url}</a> : doc.uri} · {sizeLabel(doc.chars)}
                                </div>
                            </div>
                            {isAdmin && source.kind === 'text' ? (
                                <ConfirmDialog destructive title={`Delete “${doc.title}”?`} description="Agents can no longer find this page." confirmLabel="Delete page" onConfirm={() => removeDoc.mutate({ id: doc.id })}>
                                    <Button size="icon-sm" variant="ghost" aria-label={`Delete ${doc.title}`}><Trash2Icon /></Button>
                                </ConfirmDialog>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            {isAdmin && source.kind === 'text' ? <AddPage sourceId={source.id} /> : null}
        </div>
    );
}

function AddPage({ sourceId }: { sourceId: string }) {
    const queryClient = useQueryClient();
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const add = useMutation(
        orpc.knowledge.addText.mutationOptions({
            onSuccess: () => {
                toast.success('Page added');
                setTitle('');
                setBody('');
                void invalidateRouters(queryClient, 'knowledge');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <form className="grid gap-3 rounded-md border bg-muted/30 p-3" onSubmit={(event) => { event.preventDefault(); add.mutate({ sourceId, title: title.trim(), body: body.trim() }); }}>
            <p className="text-sm font-medium">Add a page</p>
            <TextField label="Title" value={title} maxLength={200} onChange={setTitle} placeholder="Deploying to staging" />
            <Field label="Text (Markdown)" htmlFor={`page-body-${sourceId}`}>
                <Textarea id={`page-body-${sourceId}`} rows={7} className="font-mono text-xs" maxLength={200_000} value={body} onChange={(event) => setBody(event.target.value)} placeholder={'# Deploying to staging\n\nRun `make deploy ENV=staging`…'} />
            </Field>
            <div>
                <LoadingButton type="submit" size="sm" disabled={!title.trim() || !body.trim()} loading={add.isPending}>Add page</LoadingButton>
            </div>
        </form>
    );
}
