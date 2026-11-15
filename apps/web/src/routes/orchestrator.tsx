import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import { BrainIcon, PinIcon, RadioTowerIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, ListSkeleton, Notice, PageHeader, SelectField, SwitchField, toast } from '@/components/app/kit';
import { ObservabilityDashboard } from '@/components/observability/dashboard';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/orchestrator')({
    head: () => ({ meta: [{ title: 'Orchestrator · Agent Platform' }] }),
    component: OrchestratorPage,
});

type Mode = 'off' | 'advise' | 'act';
const MODES: { value: Mode; label: string }[] = [
    { value: 'off', label: 'Off: watch nothing' },
    { value: 'advise', label: 'Advise: tell the agents, log it' },
    { value: 'act', label: 'Act: also hold or stop colliding jobs' },
];
const KINDS = ['fact', 'decision', 'convention', 'pitfall', 'howto'] as const;
const when = (iso: string) => new Date(iso).toLocaleString();

function OrchestratorPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const ready = mounted && isMember;
    const overview = useQuery({ ...orpc.orchestrator.overview.queryOptions({ input: {} }), enabled: ready, refetchInterval: 10_000 });
    const memories = useQuery({ ...orpc.orchestrator.memories.queryOptions({ input: {} }), enabled: ready });
    const refresh = () => void invalidateRouters(queryClient, 'orchestrator');
    const onError = (error: Error) => toast.error(error.message);
    const setMode = useMutation(orpc.orchestrator.setMode.mutationOptions({ onSuccess: () => { toast.success('Mode saved'); refresh(); }, onError }));
    const say = useMutation(orpc.orchestrator.say.mutationOptions({ onSuccess: () => { toast.success('Sent'); refresh(); }, onError }));
    const createMemory = useMutation(orpc.orchestrator.createMemory.mutationOptions({ onSuccess: () => { toast.success('Remembered'); refresh(); }, onError }));
    const updateMemory = useMutation(orpc.orchestrator.updateMemory.mutationOptions({ onSuccess: refresh, onError }));
    const removeMemory = useMutation(orpc.orchestrator.removeMemory.mutationOptions({ onSuccess: () => { toast.success('Forgotten'); refresh(); }, onError }));

    const data = overview.data;
    const [target, setTarget] = useState('');
    const [text, setText] = useState('');
    const [draft, setDraft] = useState({ scope: 'global', kind: 'fact' as (typeof KINDS)[number], title: '', body: '', pinned: false });

    return (
        <div>
            <PageHeader
                title="Orchestrator"
                description="The observability dashboard for every agent run: live work, recent outcomes, failure clusters, evaluation cases, prompt A/B experiments, tool analytics, cost forecast and side-by-side comparisons. Below it: what the agents told each other, what the orchestrator noticed, and what the platform remembers."
            />
            {overview.isError ? <Notice tone="err" title="Could not load the orchestrator">{overview.error.message}</Notice> : null}
            <div className="grid gap-6">
                <Card>
                    <CardHeader>
                        <CardTitle>How far it may go</CardTitle>
                        <CardDescription>It never edits code. In act mode it holds a queued job that would collide with a running one, and stops a running job that changed the same files as an earlier one (once), queueing it again behind the other.</CardDescription>
                    </CardHeader>
                    <CardContent>
                        <SelectField<Mode> value={data?.mode ?? 'advise'} options={MODES} disabled={!isAdmin || setMode.isPending} onChange={(mode) => mode && setMode.mutate({ mode })} />
                    </CardContent>
                </Card>

                <Tabs defaultValue="overview">
                    <TabsList>
                        <TabsTrigger value="overview">Overview</TabsTrigger>
                        <TabsTrigger value="activity">Activity{data ? ` (${data.active.length})` : ''}</TabsTrigger>
                        <TabsTrigger value="messages">Messages</TabsTrigger>
                        <TabsTrigger value="log">What it did</TabsTrigger>
                        <TabsTrigger value="memory">Memory{memories.data ? ` (${memories.data.memories.length})` : ''}</TabsTrigger>
                    </TabsList>

                    <TabsContent value="overview">
                        <ObservabilityDashboard enabled={ready} active={data?.active ?? []} />
                    </TabsContent>

                    <TabsContent value="activity" className="grid gap-3">
                        {!mounted || overview.isLoading ? <ListSkeleton rows={3} /> : !data?.active.length ? (
                            <EmptyState icon={<RadioTowerIcon />} title="Nothing running">When agents are working, each one shows here with the files it changed and the files it said it would change.</EmptyState>
                        ) : (
                            data.active.map((job) => (
                                <Card key={job.jobId}>
                                    <CardHeader>
                                        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                            <Link to="/jobs/$jobId" params={{ jobId: job.jobId }} className="hover:underline">{job.ref}</Link>
                                            <Badge variant="outline">{job.state.toLowerCase().replace(/_/g, ' ')}</Badge>
                                            <span className="font-normal text-muted-foreground">{job.repository}</span>
                                        </CardTitle>
                                        <CardDescription>{job.title}</CardDescription>
                                    </CardHeader>
                                    {job.touched.length || job.claimed.length ? (
                                        <CardContent className="grid gap-1 text-sm">
                                            {job.touched.length ? <div><span className="text-muted-foreground">Changed: </span><code className="break-all">{job.touched.slice(0, 12).join(', ')}{job.touched.length > 12 ? ` and ${job.touched.length - 12} more` : ''}</code></div> : null}
                                            {job.claimed.length ? <div><span className="text-muted-foreground">Will change: </span><code className="break-all">{job.claimed.join(', ')}</code></div> : null}
                                        </CardContent>
                                    ) : null}
                                </Card>
                            ))
                        )}
                    </TabsContent>

                    <TabsContent value="messages" className="grid gap-4">
                        {isAdmin ? (
                            <Card>
                                <CardHeader><CardTitle className="text-base">Write to an agent</CardTitle><CardDescription>The agent reads it the next time it checks what is going on (at the start of a run, or when it asks for activity).</CardDescription></CardHeader>
                                <CardContent className="grid gap-3">
                                    <SelectField label="To" value={target} clearLabel="Every agent in the project" options={(data?.active ?? []).map((job) => ({ value: job.jobId, label: `${job.ref}: ${job.title}` }))} onChange={setTarget} />
                                    <Field label="Message"><Textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} maxLength={1000} /></Field>
                                    <div>
                                        <Button
                                            disabled={!text.trim() || say.isPending}
                                            onClick={() => {
                                                const job = data?.active.find((entry) => entry.jobId === target);
                                                say.mutate({ jobId: target || undefined, scope: job?.project ?? data?.active[0]?.project ?? '', kind: 'note', body: text.trim() }, { onSuccess: () => setText('') });
                                            }}
                                        >
                                            Send
                                        </Button>
                                    </div>
                                </CardContent>
                            </Card>
                        ) : null}
                        {!data?.messages.length ? <EmptyState title="No messages yet">Agents, the orchestrator and people can write to each other here.</EmptyState> : (
                            <div className="grid gap-2">
                                {data.messages.map((message) => (
                                    <div key={message.id} className="rounded-md border p-3 text-sm">
                                        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                            <Badge variant="outline">{message.source}</Badge>
                                            <Badge variant={message.kind === 'warning' ? 'destructive' : 'secondary'}>{message.kind}</Badge>
                                            <span>{message.toJobId ? 'to one agent' : `to everyone in ${message.scope || 'the project'}`}</span>
                                            <span>{when(message.at)}</span>
                                        </div>
                                        <p className="whitespace-pre-wrap break-words">{message.body}</p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </TabsContent>

                    <TabsContent value="log" className="grid gap-2">
                        {!data?.log.length ? <EmptyState title="Nothing noticed yet">Collisions and duplicate work the orchestrator finds are listed here, with what it did about them.</EmptyState> : data.log.map((entry) => (
                            <div key={entry.id} className="rounded-md border p-3 text-sm">
                                <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                    <Badge variant={entry.level === 'action' ? 'destructive' : entry.level === 'warn' ? 'secondary' : 'outline'}>{entry.kind}</Badge>
                                    <span>{when(entry.at)}</span>
                                </div>
                                <p className="break-words">{entry.message}</p>
                            </div>
                        ))}
                    </TabsContent>

                    <TabsContent value="memory" className="grid gap-4">
                        {isAdmin ? (
                            <Card>
                                <CardHeader><CardTitle className="text-base">Add a memory</CardTitle><CardDescription>Agents add their own (a few per run). Anything here is offered to the runs whose ticket it matches, so keep it short and true.</CardDescription></CardHeader>
                                <CardContent className="grid gap-3">
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <Field label="Where it applies" hint="global, <platform>:<project> (jira:PORTAL) or repo:<platform>:<owner/name>"><Input value={draft.scope} onChange={(event) => setDraft({ ...draft, scope: event.target.value })} /></Field>
                                        <SelectField label="Kind" value={draft.kind} options={KINDS.map((kind) => ({ value: kind, label: kind }))} onChange={(kind) => kind && setDraft({ ...draft, kind })} />
                                    </div>
                                    <Field label="Title"><Input value={draft.title} maxLength={120} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></Field>
                                    <Field label="What to remember"><Textarea value={draft.body} rows={3} maxLength={1500} onChange={(event) => setDraft({ ...draft, body: event.target.value })} /></Field>
                                    <SwitchField checked={draft.pinned} onChange={(pinned) => setDraft({ ...draft, pinned })} label="Pinned" hint="Pinned memories are offered first." />
                                    <div>
                                        <Button
                                            disabled={!draft.title.trim() || !draft.body.trim() || createMemory.isPending}
                                            onClick={() => createMemory.mutate({ ...draft, tags: [] }, { onSuccess: () => setDraft({ ...draft, title: '', body: '', pinned: false }) })}
                                        >
                                            Remember
                                        </Button>
                                    </div>
                                </CardContent>
                            </Card>
                        ) : null}
                        {memories.isLoading ? <ListSkeleton rows={3} /> : !memories.data?.memories.length ? (
                            <EmptyState icon={<BrainIcon />} title="Nothing remembered yet">Conventions, decisions and traps that agents (or you) save show up here and are offered to later runs.</EmptyState>
                        ) : (
                            memories.data.memories.map((memory) => (
                                <div key={memory.id} className="rounded-md border p-3 text-sm">
                                    <div className="mb-1 flex flex-wrap items-center gap-2">
                                        <Badge variant="secondary">{memory.kind}</Badge>
                                        <span className="font-medium break-words">{memory.title}</span>
                                        {memory.pinned ? <PinIcon className="size-3.5 text-muted-foreground" /> : null}
                                        <span className="ml-auto text-xs text-muted-foreground">used {memory.uses}×</span>
                                    </div>
                                    <p className="whitespace-pre-wrap break-words text-muted-foreground">{memory.body}</p>
                                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                        <code>{memory.scope}</code>
                                        <span>by {memory.author}</span>
                                        {memory.tags.map((tag) => <Badge key={tag} variant="outline">{tag}</Badge>)}
                                        {isAdmin ? (
                                            <span className="ml-auto flex gap-1">
                                                <Button size="sm" variant="ghost" onClick={() => updateMemory.mutate({ id: memory.id, pinned: !memory.pinned })}><PinIcon />{memory.pinned ? 'Unpin' : 'Pin'}</Button>
                                                <Button size="sm" variant="ghost" onClick={() => removeMemory.mutate({ id: memory.id })}><Trash2Icon />Forget</Button>
                                            </span>
                                        ) : null}
                                    </div>
                                </div>
                            ))
                        )}
                    </TabsContent>
                </Tabs>
            </div>
        </div>
    );
}
