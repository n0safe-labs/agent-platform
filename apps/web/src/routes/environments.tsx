import { useEffect, useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { BookOpenIcon, BrainIcon, CheckIcon, ExternalLinkIcon, FileTextIcon, GlobeIcon, LinkIcon, PaperclipIcon, PencilIcon, PlusIcon, StickyNoteIcon, Trash2Icon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { ConfirmDialog, EmptyState, Field, ListSkeleton, LoadingButton, Notice, PageHeader, SelectField, StatusBadge, SwitchField, TextField, toast } from '@/components/app/kit';
import { ResultBar } from '@/components/app/test-results';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
    LINK_KIND_LABEL,
    addApplies,
    appliesLabel,
    cleanEndpoints,
    compareEnvironments,
    effectiveAllowWrites,
    effectiveProtected,
    emptyEndpoint,
    endpointProblem,
    factsToRows,
    kindSuggestions,
    rowsToFacts,
    ENDPOINT_TYPES,
    type EndpointRow,
    type FactRow,
} from '@/lib/environment-form';
import { relativeTime } from '@/lib/format';

export const Route = createFileRoute('/environments')({
    head: () => ({ meta: [{ title: 'Environments · Agent Platform' }] }),
    component: EnvironmentsPage,
});

type Outputs = InferContractRouterOutputs<AppContract>;
type Environment = Outputs['environments']['overview']['environments'][number];
type EnvLink = Environment['links'][number];
type EnvRequest = Outputs['environments']['overview']['requests'][number];
type TestRun = Outputs['environments']['overview']['runs'][number];
type Place = Outputs['codeHost']['scopes']['scopes'][number];

const OTHER_SCOPE = '__other__';

/** "global" is the organisation; `repo:<platform>:<owner/name>` a repository; anything else `<platform>:<project>`. */
function scopeTitle(scope: string): string {
    if (scope === 'global') return 'Organisation';
    if (scope.startsWith('repo:')) return `Repository ${scope.slice(5)}`;
    return `Project ${scope}`;
}

function KindBadge({ kind }: { kind: string }) {
    if (kind.toLowerCase() === 'production') return <StatusBadge tone="err">production</StatusBadge>;
    return <Badge variant="secondary">{kind}</Badge>;
}

function EnvironmentsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth();
    const ready = mounted && isMember;
    const overview = useQuery({ ...orpc.environments.overview.queryOptions({ input: {} }), enabled: ready, refetchInterval: 15_000 });
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled: ready && isAdmin });
    const data = overview.data;
    const places = scopes.data?.scopes ?? [];

    const groups = useMemo(() => {
        const byScope = new Map<string, Environment[]>();
        for (const environment of [...(data?.environments ?? [])].sort(compareEnvironments)) byScope.set(environment.scope, [...(byScope.get(environment.scope) ?? []), environment]);
        return [...byScope.entries()].sort(([a], [b]) => (a === 'global' ? -1 : b === 'global' ? 1 : a.localeCompare(b)));
    }, [data]);
    const kinds = useMemo(() => kindSuggestions((data?.environments ?? []).map((environment) => environment.kind)), [data]);

    return (
        <div className="grid gap-6">
            <PageHeader title="Environments" description="Where the software runs, what to know about each place, and the notes and knowledge attached to it. Agents use this to try their changes, and ask here when they need one that does not exist yet." />
            <Notice tone="info" title="How agents use environments">
                <ul className="list-disc space-y-0.5 pl-5">
                    <li>A protected environment (production by default) is never written to: agents only read from it.</li>
                    <li>An environment an agent found is a proposal until an administrator confirms it.</li>
                    <li>Never put passwords, keys or tokens in notes, facts or attached context. Everyone with access to this page can read them.</li>
                </ul>
            </Notice>
            {overview.isError ? <Notice tone="err" title="Could not load the environments">{overview.error.message}</Notice> : null}

            <section className="grid gap-4">
                <h2 className="text-lg font-semibold tracking-tight">Registered environments</h2>
                {!ready || overview.isLoading ? <ListSkeleton rows={3} /> : !groups.length ? (
                    <EmptyState icon={<GlobeIcon />} title="No environment yet">Add the places your software runs below, or let an agent propose one.</EmptyState>
                ) : (
                    groups.map(([scope, items]) => (
                        <div key={scope} className="grid gap-3">
                            <h3 className="text-sm font-medium text-muted-foreground">{scopeTitle(scope)}</h3>
                            <div className="grid gap-4 xl:grid-cols-2">
                                {items.map((environment) => <EnvironmentCard key={environment.id} environment={environment} isAdmin={isAdmin} kinds={kinds} places={places} />)}
                            </div>
                        </div>
                    ))
                )}
            </section>

            {isAdmin ? <AddEnvironment kinds={kinds} places={places} /> : null}

            <RequestsSection requests={data?.requests ?? []} environments={data?.environments ?? []} isAdmin={isAdmin} />
            <RunsSection runs={data?.runs ?? []} loading={!ready || overview.isLoading} />
        </div>
    );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <div className="grid gap-2 border-t pt-3 first:border-t-0 first:pt-0">
            <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h4>
            {children}
        </div>
    );
}

function Chip({ children, onRemove, label }: { children: ReactNode; onRemove?: () => void; label?: string }) {
    return (
        <span className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/50 px-2.5 py-0.5 text-xs">
            <span className="min-w-0 break-all">{children}</span>
            {onRemove ? (
                <button type="button" className="rounded-full text-muted-foreground hover:text-foreground" aria-label={label ?? 'Remove'} onClick={onRemove}><XIcon className="size-3" /></button>
            ) : null}
        </span>
    );
}

function EnvironmentCard({ environment, isAdmin, kinds, places }: { environment: Environment; isAdmin: boolean; kinds: string[]; places: Place[] }) {
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState(false);
    const refresh = () => void invalidateRouters(queryClient, 'environments');
    const onError = (error: Error) => toast.error(error.message);
    const update = useMutation(orpc.environments.update.mutationOptions({ onSuccess: refresh, onError }));
    const remove = useMutation(orpc.environments.remove.mutationOptions({ onSuccess: () => { toast.success('Environment deleted'); refresh(); }, onError }));
    const agentMade = environment.source === 'agent';
    const facts = Object.entries(environment.facts);

    return (
        <Card className={environment.status === 'retired' ? 'opacity-60' : undefined}>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    <span className="break-all">{environment.name}</span>
                    <KindBadge kind={environment.kind} />
                    {environment.status === 'proposed' ? <StatusBadge tone="warn">Found by an agent, not confirmed</StatusBadge> : environment.status === 'confirmed' ? <StatusBadge tone="ok">Confirmed</StatusBadge> : <StatusBadge>Retired</StatusBadge>}
                </CardTitle>
                <CardDescription>{scopeTitle(environment.scope)}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 text-sm">
                <Section title="Where">
                    <ul className="grid gap-1.5">
                        <EndpointLine name="Website" type="web" url={environment.baseUrl} />
                        {environment.apiUrl ? <EndpointLine name="API" type="api" url={environment.apiUrl} /> : null}
                        {environment.endpoints.map((endpoint) => <EndpointLine key={`${endpoint.name}:${endpoint.url}`} name={endpoint.name} type={endpoint.type} url={endpoint.url} notes={endpoint.notes} />)}
                    </ul>
                </Section>

                <Section title="Rules">
                    <div className="flex flex-wrap items-center gap-2">
                        {environment.protected ? <StatusBadge tone="err">Protected · never written to</StatusBadge> : environment.allowWrites ? <StatusBadge tone="warn">Writes allowed</StatusBadge> : <Badge variant="outline">Read-only</Badge>}
                        {environment.lastResult === 'pass' ? <StatusBadge tone="ok">Last test passed</StatusBadge> : environment.lastResult === 'fail' ? <StatusBadge tone="err">Last test failed</StatusBadge> : <Badge variant="outline">Not tested yet</Badge>}
                    </div>
                    {isAdmin ? (
                        <div className="grid gap-3 sm:grid-cols-2">
                            <SwitchField
                                checked={environment.protected}
                                disabled={update.isPending}
                                onChange={(value) => update.mutate({ id: environment.id, protected: value, ...(value ? { allowWrites: false } : {}) })}
                                label="Protected"
                                hint="A test run only reads here, whatever else is set. On by default for production."
                            />
                            <SwitchField
                                checked={effectiveAllowWrites(environment.allowWrites, environment.protected)}
                                disabled={environment.protected || update.isPending}
                                onChange={(allowWrites) => update.mutate({ id: environment.id, allowWrites })}
                                label="Allow writes"
                                hint={environment.protected ? 'Turn protection off first.' : 'Lets agents create or change data while testing. Only for disposable data.'}
                            />
                        </div>
                    ) : null}
                    {environment.status === 'proposed' && isAdmin ? <div><Button size="sm" disabled={update.isPending} onClick={() => update.mutate({ id: environment.id, status: 'confirmed' })}><CheckIcon />Confirm this environment</Button></div> : null}
                </Section>

                <Section title="What to know">
                    {environment.notes ? <p className="whitespace-pre-wrap break-words text-muted-foreground">{environment.notes}</p> : null}
                    {facts.length ? (
                        <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1">
                            {facts.map(([key, value]) => (
                                <div key={key} className="contents">
                                    <dt className="text-muted-foreground">{key}</dt>
                                    <dd className="break-words">{value}</dd>
                                </div>
                            ))}
                        </dl>
                    ) : null}
                    {environment.appliesTo.length ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs text-muted-foreground">Also serves</span>
                            {environment.appliesTo.map((entry) => <Chip key={entry}>{appliesLabel(entry)}</Chip>)}
                        </div>
                    ) : null}
                    {!environment.notes && !facts.length && !environment.appliesTo.length ? <p className="text-muted-foreground">Nothing written down yet.{isAdmin ? ' Use Edit to add notes and facts.' : ''}</p> : null}
                </Section>

                <Section title="Context">
                    <LinksSection environment={environment} isAdmin={isAdmin} />
                </Section>

                <p className="text-xs text-muted-foreground">
                    {environment.lastVerifiedAt ? <>Last verified <span title={environment.lastVerifiedAt}>{relativeTime(environment.lastVerifiedAt)}</span> · </> : 'Never verified · '}
                    {agentMade ? (
                        environment.sourceJobId ? <>Added by agent from job <Link to="/jobs/$jobId" params={{ jobId: environment.sourceJobId }} className="underline underline-offset-4">{environment.sourceJobId.slice(0, 8)}</Link></> : 'Added by an agent'
                    ) : `Added by ${environment.source.replace(/^user:/, '') || 'a user'}`}
                </p>
                {isAdmin ? (
                    <div className="flex flex-wrap items-center gap-1 border-t pt-3">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(true)}><PencilIcon />Edit</Button>
                        {environment.status !== 'retired' ? <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => update.mutate({ id: environment.id, status: 'retired' })}>Retire</Button> : null}
                        <ConfirmDialog title={`Delete ${environment.name}?`} description="It is removed for good, with what is attached to it. Past test runs stay." confirmLabel="Delete" destructive onConfirm={() => remove.mutate({ id: environment.id })}>
                            <Button size="sm" variant="ghost"><Trash2Icon />Delete</Button>
                        </ConfirmDialog>
                    </div>
                ) : null}
            </CardContent>
            {editing ? <EditDialog environment={environment} kinds={kinds} places={places} onClose={() => setEditing(false)} /> : null}
        </Card>
    );
}

function EndpointLine({ name, type, url, notes }: { name: string; type: string; url: string; notes?: string }) {
    const web = /^https?:\/\//i.test(url);
    return (
        <li className="grid gap-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-medium">{name}</span>
                <Badge variant="outline" className="text-[10px]">{type}</Badge>
                {web ? (
                    <a href={url} target="_blank" rel="noreferrer noopener" className="inline-flex min-w-0 items-center gap-1 break-all text-muted-foreground underline underline-offset-4">{url}<ExternalLinkIcon className="size-3 shrink-0" /></a>
                ) : (
                    <code className="break-all text-muted-foreground">{url}</code>
                )}
            </div>
            {notes ? <p className="text-xs break-words text-muted-foreground">{notes}</p> : null}
        </li>
    );
}

const LINK_ICON: Record<string, ReactNode> = {
    note: <StickyNoteIcon />,
    knowledge_source: <BookOpenIcon />,
    knowledge_doc: <FileTextIcon />,
    memory: <BrainIcon />,
};

function LinksSection({ environment, isAdmin }: { environment: Environment; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const [attaching, setAttaching] = useState(false);
    const remove = useMutation(
        orpc.environments.removeLink.mutationOptions({
            onSuccess: () => { toast.success('Detached'); void invalidateRouters(queryClient, 'environments'); },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <div className="grid gap-2">
            {environment.links.length ? (
                <ul className="grid gap-2">
                    {environment.links.map((link: EnvLink) => (
                        <li key={link.id} className="flex items-start gap-2 rounded-md border p-2">
                            <span className="mt-0.5 text-muted-foreground [&_svg]:size-4">{LINK_ICON[link.targetKind] ?? <LinkIcon />}</span>
                            <div className="grid min-w-0 flex-1 gap-0.5">
                                <p className="flex flex-wrap items-center gap-2"><span className="font-medium break-words">{link.title || LINK_KIND_LABEL[link.targetKind]}</span><Badge variant="outline" className="text-[10px]">{LINK_KIND_LABEL[link.targetKind] ?? link.targetKind}</Badge></p>
                                {link.body ? <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-muted-foreground">{link.body}</p> : null}
                            </div>
                            {isAdmin ? (
                                <ConfirmDialog title="Detach this?" description="It is removed from this environment only. The note, page or memory itself is not deleted, except a note written here." confirmLabel="Detach" destructive onConfirm={() => remove.mutate({ id: link.id })}>
                                    <Button size="icon" variant="ghost" className="size-7" aria-label={`Detach ${link.title}`}><XIcon /></Button>
                                </ConfirmDialog>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : <p className="text-muted-foreground">Nothing attached. Knowledge attached here is searched first when an agent works on this environment.</p>}
            {isAdmin ? <div><Button size="sm" variant="outline" onClick={() => setAttaching(true)}><PaperclipIcon />Attach</Button></div> : null}
            {attaching ? <AttachDialog environment={environment} onClose={() => setAttaching(false)} /> : null}
        </div>
    );
}

type AttachKind = 'note' | 'knowledge_source' | 'knowledge_doc' | 'memory';

function AttachDialog({ environment, onClose }: { environment: Environment; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [kind, setKind] = useState<AttachKind>('note');
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [sourceId, setSourceId] = useState('');
    const [docId, setDocId] = useState('');
    const [memoryId, setMemoryId] = useState('');
    const needsSources = kind === 'knowledge_source' || kind === 'knowledge_doc';
    const sources = useQuery({ ...orpc.knowledge.overview.queryOptions({ input: {} }), enabled: needsSources });
    const docs = useQuery({ ...orpc.knowledge.docs.queryOptions({ input: { sourceId, limit: 200 } }), enabled: kind === 'knowledge_doc' && Boolean(sourceId) });
    const memories = useQuery({ ...orpc.orchestrator.memories.queryOptions({ input: {} }), enabled: kind === 'memory' });
    const add = useMutation(
        orpc.environments.addLink.mutationOptions({
            onSuccess: () => { toast.success('Attached'); void invalidateRouters(queryClient, 'environments'); onClose(); },
            onError: (error) => toast.error(error.message),
        }),
    );

    const source = sources.data?.sources.find((entry) => entry.id === sourceId);
    const doc = docs.data?.docs.find((entry) => entry.id === docId);
    const memory = memories.data?.memories.find((entry) => entry.id === memoryId);
    const valid = kind === 'note' ? Boolean(body.trim()) : kind === 'knowledge_source' ? Boolean(sourceId) : kind === 'knowledge_doc' ? Boolean(docId) : Boolean(memoryId);

    const submit = () => {
        const base = { environmentId: environment.id, targetKind: kind };
        if (kind === 'note') add.mutate({ ...base, ...(title.trim() ? { title: title.trim() } : {}), body: body.trim() });
        else if (kind === 'knowledge_source') add.mutate({ ...base, targetId: sourceId, title: (source?.name ?? '').slice(0, 120) });
        else if (kind === 'knowledge_doc') add.mutate({ ...base, targetId: docId, title: (doc?.title ?? '').slice(0, 120) });
        else add.mutate({ ...base, targetId: memoryId, title: (memory?.title ?? '').slice(0, 120) });
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Attach to {environment.name}</DialogTitle>
                    <DialogDescription>What an agent should know when it works here. No passwords, keys or tokens.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    <ToggleGroup type="single" variant="outline" value={kind} className="flex-wrap" onValueChange={(value) => { if (value) setKind(value as AttachKind); }}>
                        <ToggleGroupItem value="note">Write a note</ToggleGroupItem>
                        <ToggleGroupItem value="knowledge_source">Knowledge source</ToggleGroupItem>
                        <ToggleGroupItem value="knowledge_doc">Knowledge page</ToggleGroupItem>
                        <ToggleGroupItem value="memory">Memory</ToggleGroupItem>
                    </ToggleGroup>

                    {kind === 'note' ? (
                        <>
                            <TextField label="Title (optional)" maxLength={120} placeholder="Test accounts" value={title} onChange={setTitle} />
                            <Field label="Note"><Textarea rows={6} maxLength={4000} value={body} onChange={(event) => setBody(event.target.value)} /></Field>
                        </>
                    ) : null}
                    {needsSources ? (
                        <SelectField
                            label="Knowledge source"
                            value={sourceId}
                            placeholder={sources.isLoading ? 'Loading…' : 'Choose a source'}
                            options={(sources.data?.sources ?? []).map((entry) => ({ value: entry.id, label: `${entry.name} · ${entry.scope === 'global' ? 'Organisation' : entry.scope}` }))}
                            onChange={(value) => { setSourceId(value); setDocId(''); }}
                            hint={sources.isSuccess && !sources.data.sources.length ? 'No knowledge source yet. Add one on the Knowledge page.' : undefined}
                        />
                    ) : null}
                    {kind === 'knowledge_doc' && sourceId ? (
                        <SelectField
                            label="Page"
                            value={docId}
                            placeholder={docs.isLoading ? 'Loading…' : 'Choose a page'}
                            options={(docs.data?.docs ?? []).map((entry) => ({ value: entry.id, label: entry.title }))}
                            onChange={setDocId}
                            hint={docs.isSuccess && !docs.data.docs.length ? 'This source has no page yet.' : undefined}
                        />
                    ) : null}
                    {kind === 'memory' ? (
                        <SelectField
                            label="Memory"
                            value={memoryId}
                            placeholder={memories.isLoading ? 'Loading…' : 'Choose a memory'}
                            options={(memories.data?.memories ?? []).map((entry) => ({ value: entry.id, label: `${entry.title} · ${entry.scope === 'global' ? 'Organisation' : entry.scope}` }))}
                            onChange={setMemoryId}
                            hint={memories.isSuccess && !memories.data.memories.length ? 'Nothing remembered yet.' : undefined}
                        />
                    ) : null}
                    {sources.isError || docs.isError || memories.isError ? <Notice tone="err">{(sources.error ?? docs.error ?? memories.error)?.message}</Notice> : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton loading={add.isPending} disabled={!valid} onClick={submit}>Attach</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Everything the environment form edits, as the fields hold it. */
interface Draft {
    kind: string;
    baseUrl: string;
    apiUrl: string;
    notes: string;
    endpoints: EndpointRow[];
    facts: FactRow[];
    appliesTo: string[];
    /** null: follow the kind (production is protected). */
    protectedChoice: boolean | null;
    allowWrites: boolean;
}

const newDraft = (): Draft => ({ kind: 'staging', baseUrl: '', apiUrl: '', notes: '', endpoints: [], facts: [], appliesTo: [], protectedChoice: null, allowWrites: false });
const draftOf = (environment: Environment): Draft => ({
    kind: environment.kind,
    baseUrl: environment.baseUrl,
    apiUrl: environment.apiUrl ?? '',
    notes: environment.notes,
    endpoints: environment.endpoints.map((endpoint) => ({ ...endpoint })),
    facts: factsToRows(environment.facts),
    appliesTo: [...environment.appliesTo],
    protectedChoice: environment.protected,
    allowWrites: environment.allowWrites,
});

function payloadOf(draft: Draft) {
    const isProtected = effectiveProtected(draft.kind, draft.protectedChoice);
    return {
        kind: draft.kind.trim(),
        baseUrl: draft.baseUrl.trim(),
        endpoints: cleanEndpoints(draft.endpoints),
        notes: draft.notes.trim(),
        facts: rowsToFacts(draft.facts),
        appliesTo: draft.appliesTo,
        protected: isProtected,
        allowWrites: effectiveAllowWrites(draft.allowWrites, isProtected),
    };
}

function draftProblem(draft: Draft): string | null {
    if (!draft.kind.trim()) return 'Give the kind a label.';
    if (!draft.baseUrl.trim()) return 'Enter the address.';
    return endpointProblem(draft.endpoints);
}

function KindField({ value, kinds, onChange }: { value: string; kinds: string[]; onChange: (value: string) => void }) {
    const list = useId();
    return (
        <Field label="Kind" hint="Any label: production, staging, qa-eu, customer-demo… Pick a suggestion or type your own.">
            <Input list={list} maxLength={40} value={value} onChange={(event) => onChange(event.target.value)} placeholder="staging" />
            <datalist id={list}>{kinds.map((kind) => <option key={kind} value={kind} />)}</datalist>
        </Field>
    );
}

function EndpointsEditor({ rows, onChange }: { rows: EndpointRow[]; onChange: (rows: EndpointRow[]) => void }) {
    const list = useId();
    const patch = (index: number, next: Partial<EndpointRow>) => onChange(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
    return (
        <div className="grid gap-2">
            <datalist id={list}>{ENDPOINT_TYPES.map((type) => <option key={type} value={type} />)}</datalist>
            {rows.map((row, index) => (
                <div key={index} className="grid gap-2 rounded-md border p-2">
                    <div className="grid gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_7rem]">
                        <Input aria-label="Name" placeholder="Admin" maxLength={40} value={row.name} onChange={(event) => patch(index, { name: event.target.value })} />
                        <Input aria-label="Address" placeholder="https://admin.staging.example.com" maxLength={500} value={row.url} onChange={(event) => patch(index, { url: event.target.value })} />
                        <Input aria-label="Type" list={list} placeholder="web" maxLength={30} value={row.type} onChange={(event) => patch(index, { type: event.target.value })} />
                    </div>
                    <div className="flex gap-2">
                        <Input aria-label="Notes" placeholder="Notes (optional): who may use it, what it is for" maxLength={300} value={row.notes} onChange={(event) => patch(index, { notes: event.target.value })} />
                        <Button type="button" size="icon" variant="ghost" aria-label="Remove this address" onClick={() => onChange(rows.filter((_, at) => at !== index))}><Trash2Icon /></Button>
                    </div>
                </div>
            ))}
            <div><Button type="button" size="sm" variant="outline" onClick={() => onChange([...rows, emptyEndpoint()])}><PlusIcon />Add an address</Button></div>
        </div>
    );
}

function FactsEditor({ rows, onChange }: { rows: FactRow[]; onChange: (rows: FactRow[]) => void }) {
    const patch = (index: number, next: Partial<FactRow>) => onChange(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
    return (
        <div className="grid gap-2">
            {rows.map((row, index) => (
                <div key={index} className="flex gap-2">
                    <Input aria-label="Fact" className="w-2/5" placeholder="region" maxLength={40} value={row.key} onChange={(event) => patch(index, { key: event.target.value })} />
                    <Input aria-label="Value" className="flex-1" placeholder="eu-west-1" maxLength={300} value={row.value} onChange={(event) => patch(index, { value: event.target.value })} />
                    <Button type="button" size="icon" variant="ghost" aria-label="Remove this fact" onClick={() => onChange(rows.filter((_, at) => at !== index))}><Trash2Icon /></Button>
                </div>
            ))}
            <div><Button type="button" size="sm" variant="outline" onClick={() => onChange([...rows, { key: '', value: '' }])}><PlusIcon />Add a fact</Button></div>
        </div>
    );
}

function AppliesEditor({ value, onChange, places }: { value: string[]; onChange: (value: string[]) => void; places: Place[] }) {
    const list = useId();
    const [text, setText] = useState('');
    const add = () => {
        onChange(addApplies(value, text));
        setText('');
    };
    return (
        <Field label="Also serves" hint="Other projects or repositories that use this environment: <platform>:<project> or repo:<platform>:<owner/name>.">
            {value.length ? <div className="flex flex-wrap gap-1.5">{value.map((entry) => <Chip key={entry} label={`Remove ${entry}`} onRemove={() => onChange(value.filter((item) => item !== entry))}>{appliesLabel(entry)}</Chip>)}</div> : null}
            <div className="flex gap-2">
                <Input
                    list={list}
                    value={text}
                    placeholder="github:owner/other-app"
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                            event.preventDefault();
                            add();
                        }
                    }}
                />
                <Button type="button" variant="outline" disabled={!text.trim()} onClick={add}>Add</Button>
            </div>
            <datalist id={list}>{places.map((place) => <option key={`${place.platform}:${place.id}`} value={`${place.platform}:${place.id}`} label={place.label} />)}</datalist>
        </Field>
    );
}

/** The fields shared by "add" and "edit", in the same four groups as the card. */
function EnvironmentFields({ draft, onChange, kinds, places }: { draft: Draft; onChange: (draft: Draft) => void; kinds: string[]; places: Place[] }) {
    const isProtected = effectiveProtected(draft.kind, draft.protectedChoice);
    const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
    return (
        <div className="grid gap-5">
            <Section title="Where">
                <div className="grid gap-4 sm:grid-cols-2">
                    <KindField value={draft.kind} kinds={kinds} onChange={(kind) => set({ kind })} />
                    <TextField label="Address" placeholder="https://staging.example.com" value={draft.baseUrl} onChange={(baseUrl) => set({ baseUrl })} />
                    <TextField label="API address (optional)" placeholder="https://api.staging.example.com" value={draft.apiUrl} onChange={(apiUrl) => set({ apiUrl })} />
                </div>
                <Field label="More addresses" hint="An admin console, the docs, a health check: anything an agent may need to reach.">
                    <EndpointsEditor rows={draft.endpoints} onChange={(endpoints) => set({ endpoints })} />
                </Field>
            </Section>
            <Section title="Rules">
                <SwitchField
                    checked={isProtected}
                    onChange={(value) => set({ protectedChoice: value, allowWrites: value ? false : draft.allowWrites })}
                    label="Protected"
                    hint="A protected environment is only read, never written to, whatever else is set. Production is protected unless you turn this off."
                />
                <SwitchField
                    checked={effectiveAllowWrites(draft.allowWrites, isProtected)}
                    disabled={isProtected}
                    onChange={(allowWrites) => set({ allowWrites })}
                    label="Allow writes"
                    hint={isProtected ? 'Not available while the environment is protected.' : 'Lets agents create or change data while testing. Leave off unless the data is disposable.'}
                />
            </Section>
            <Section title="What to know">
                <Field label="Notes (optional)" hint="How to reach it, test accounts to use, what to avoid. No passwords, keys or tokens.">
                    <Textarea rows={3} maxLength={1500} value={draft.notes} onChange={(event) => set({ notes: event.target.value })} />
                </Field>
                <Field label="Facts" hint="Short key and value pairs an agent can read: region, owner, data reset schedule…">
                    <FactsEditor rows={draft.facts} onChange={(facts) => set({ facts })} />
                </Field>
                <AppliesEditor value={draft.appliesTo} onChange={(appliesTo) => set({ appliesTo })} places={places} />
            </Section>
        </div>
    );
}

function EditDialog({ environment, kinds, places, onClose }: { environment: Environment; kinds: string[]; places: Place[]; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState<Draft>(() => draftOf(environment));
    const problem = draftProblem(draft);
    const save = useMutation(
        orpc.environments.update.mutationOptions({
            onSuccess: () => { toast.success('Saved'); void invalidateRouters(queryClient, 'environments'); onClose(); },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Edit {environment.name}</DialogTitle>
                    <DialogDescription>{scopeTitle(environment.scope)}. No secrets in the notes or facts. Attached context is managed on the card.</DialogDescription>
                </DialogHeader>
                <EnvironmentFields draft={draft} onChange={setDraft} kinds={kinds} places={places} />
                {problem ? <p className="text-sm text-destructive" role="alert">{problem}</p> : null}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton loading={save.isPending} disabled={Boolean(problem)} onClick={() => save.mutate({ id: environment.id, ...payloadOf(draft), apiUrl: draft.apiUrl.trim() })}>Save</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function AddEnvironment({ kinds, places }: { kinds: string[]; places: Place[] }) {
    const queryClient = useQueryClient();
    const [scopeChoice, setScopeChoice] = useState('global');
    const [customScope, setCustomScope] = useState('');
    const [name, setName] = useState('');
    const [draft, setDraft] = useState<Draft>(newDraft);
    const create = useMutation(
        orpc.environments.create.mutationOptions({
            onSuccess: () => {
                toast.success('Environment added');
                void invalidateRouters(queryClient, 'environments');
                setDraft(newDraft());
                setName('');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const scope = scopeChoice === OTHER_SCOPE ? customScope.trim() : scopeChoice;
    const options = [
        { value: 'global', label: 'Organisation (every project)' },
        ...places.map((entry) => ({ value: `${entry.platform}:${entry.id}`, label: `${entry.platformName} · ${entry.label}` })),
        { value: OTHER_SCOPE, label: 'Another project or repository…' },
    ];
    const problem = draftProblem(draft);

    return (
        <Card>
            <CardHeader>
                <CardTitle>Add an environment</CardTitle>
                <CardDescription>Register a place agents may try changes on. Attach notes and knowledge to it once it exists.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField label="Belongs to" value={scopeChoice} options={options} onChange={(value) => value && setScopeChoice(value)} />
                    {scopeChoice === OTHER_SCOPE ? (
                        <Field label="Project or repository" hint="<platform>:<project> (jira:PORTAL) or repo:<platform>:<owner/name>"><Input value={customScope} onChange={(event) => setCustomScope(event.target.value)} /></Field>
                    ) : null}
                    <TextField label="Name" maxLength={40} placeholder="staging" value={name} onChange={setName} />
                </div>
                <EnvironmentFields draft={draft} onChange={setDraft} kinds={kinds} places={places} />
                {problem && draft.baseUrl.trim() ? <p className="text-sm text-destructive" role="alert">{problem}</p> : null}
                <div>
                    <LoadingButton
                        loading={create.isPending}
                        disabled={!scope || !name.trim() || Boolean(problem)}
                        onClick={() => create.mutate({ scope, name: name.trim(), ...payloadOf(draft), ...(draft.apiUrl.trim() ? { apiUrl: draft.apiUrl.trim() } : {}) })}
                    >
                        Add the environment
                    </LoadingButton>
                </div>
            </CardContent>
        </Card>
    );
}

function RequestsSection({ requests, environments, isAdmin }: { requests: EnvRequest[]; environments: Environment[]; isAdmin: boolean }) {
    const open = requests.filter((request) => request.status === 'open');
    const closed = requests.filter((request) => request.status !== 'open');
    return (
        <section className="grid gap-3">
            <h2 className="text-lg font-semibold tracking-tight">Requests from agents</h2>
            {!open.length ? <EmptyState title="No open request">When an agent needs an environment that is not registered, it asks here.</EmptyState> : open.map((request) => <RequestCard key={request.id} request={request} environments={environments} isAdmin={isAdmin} />)}
            {closed.length ? (
                <details className="rounded-md border p-3">
                    <summary className="cursor-pointer text-sm text-muted-foreground">{closed.length} answered request{closed.length === 1 ? '' : 's'}</summary>
                    <div className="mt-3 grid gap-3">{closed.map((request) => <RequestCard key={request.id} request={request} environments={environments} isAdmin={isAdmin} />)}</div>
                </details>
            ) : null}
        </section>
    );
}

function RequestCard({ request, environments, isAdmin }: { request: EnvRequest; environments: Environment[]; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const [environmentId, setEnvironmentId] = useState('');
    const resolve = useMutation(
        orpc.environments.resolveRequest.mutationOptions({
            onSuccess: () => { toast.success('Answered'); void invalidateRouters(queryClient, 'environments'); },
            onError: (error) => toast.error(error.message),
        }),
    );
    const candidates = environments.filter((environment) => environment.status !== 'retired' && (environment.scope === request.scope || environment.scope === 'global'));
    return (
        <div className="rounded-md border p-3 text-sm">
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {request.status === 'open' ? <StatusBadge tone="warn">Open</StatusBadge> : request.status === 'resolved' ? <StatusBadge tone="ok">Resolved</StatusBadge> : <StatusBadge>Declined</StatusBadge>}
                <span>{scopeTitle(request.scope)}</span>
                <span title={request.createdAt}>{relativeTime(request.createdAt)}</span>
                {request.jobId ? <Link to="/jobs/$jobId" params={{ jobId: request.jobId }} className="underline underline-offset-4">Job {request.jobId.slice(0, 8)}</Link> : null}
                {request.resolvedBy ? <span>by {request.resolvedBy}</span> : null}
            </div>
            <p className="font-medium break-words">{request.need}</p>
            {request.reason ? <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{request.reason}</p> : null}
            {isAdmin && request.status === 'open' ? (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                    <SelectField small className="w-56" value={environmentId} clearLabel="No environment in particular" options={candidates.map((environment) => ({ value: environment.id, label: environment.name }))} onChange={setEnvironmentId} />
                    <Button size="sm" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: request.id, status: 'resolved', ...(environmentId ? { environmentId } : {}) })}>Resolve</Button>
                    <Button size="sm" variant="outline" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: request.id, status: 'declined' })}>Decline</Button>
                </div>
            ) : null}
        </div>
    );
}

const CHECK_ICON = { pass: '✅', fail: '❌', skipped: '⏭️' } as const;

function RunsSection({ runs, loading }: { runs: TestRun[]; loading: boolean }) {
    return (
        <section className="grid gap-3">
            <h2 className="text-lg font-semibold tracking-tight">Recent test runs</h2>
            {loading ? <ListSkeleton rows={2} /> : !runs.length ? <EmptyState title="No test run yet">Start a review in “Test an environment” mode, and what the agent checked appears here.</EmptyState> : (
                <div className="grid gap-3 lg:grid-cols-2">
                    {runs.map((run) => (
                        <Card key={run.id}>
                            <CardHeader>
                                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                    <span className="break-all">{run.environmentName}</span>
                                    <Link to="/jobs/$jobId" params={{ jobId: run.jobId }} className="text-sm font-normal text-muted-foreground underline underline-offset-4">Job {run.jobId.slice(0, 8)}</Link>
                                </CardTitle>
                                <CardDescription>{scopeTitle(run.scope)} · <span title={run.createdAt}>{relativeTime(run.createdAt)}</span></CardDescription>
                            </CardHeader>
                            <CardContent className="grid gap-3 text-sm">
                                {run.summary ? <p className="whitespace-pre-wrap break-words text-muted-foreground">{run.summary}</p> : null}
                                <ResultBar passed={run.passed} failed={run.failed} skipped={run.skipped} />
                                {run.checks.length ? (
                                    <details className="rounded-md border p-2">
                                        <summary className="cursor-pointer text-muted-foreground">{run.checks.length} check{run.checks.length === 1 ? '' : 's'}</summary>
                                        <ul className="mt-2 grid gap-2">
                                            {run.checks.map((check, index) => (
                                                <li key={`${check.name}-${index}`}>
                                                    <p className="break-words"><span aria-label={check.status}>{CHECK_ICON[check.status]}</span> <span className="font-medium">{check.name}</span></p>
                                                    {check.detail ? <p className="whitespace-pre-wrap break-words pl-6 text-muted-foreground">{check.detail}</p> : null}
                                                    {check.evidence ? <pre className="mt-1 ml-6 max-h-40 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-all">{check.evidence}</pre> : null}
                                                </li>
                                            ))}
                                        </ul>
                                    </details>
                                ) : null}
                            </CardContent>
                        </Card>
                    ))}
                </div>
            )}
        </section>
    );
}
