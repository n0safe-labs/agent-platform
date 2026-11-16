import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRightIcon, GitForkIcon, LayoutGridIcon, PlusIcon, RotateCwIcon, UsersIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { AGENT_GROUPS, MAX_AGENT_INSTRUCTION, agentCounts, groupAgents, validateAgentStart, type AgentCounts, type AgentGroup, type AgentStartErrors, type SubAgent } from '@/lib/assistant-agent';
import { cn } from '@/lib/utils';
import { SubAgentsBoard } from './agent-board';
import { AgentCard } from './agent-card';

export interface SubAgentsView {
    conversationId: string;
    agents: SubAgent[];
    counts: AgentCounts;
    loading: boolean;
    error: string | null;
    refreshing: boolean;
    onRefresh: () => void;
    /** Open the Kanban board; the chat page owns the sheet so the inline progress can open it too. */
    onOpenBoard?: (() => void) | undefined;
}

/** The count and state of a conversation's sub-agents, for the button in the chat header. */
export function SubAgentsButton({ counts, expanded, onClick, className }: { counts: AgentCounts; expanded?: boolean; onClick: () => void; className?: string }) {
    return (
        <Button
            type="button"
            size="sm"
            variant={counts.live ? 'outline' : 'ghost'}
            className={cn('shrink-0 gap-1.5', className)}
            aria-label={`Sub-agents: ${counts.total} total, ${counts.live} live${counts.waiting ? `, ${counts.waiting} waiting for you` : ''}`}
            aria-expanded={expanded}
            title="Sub-agents this conversation started"
            onClick={onClick}
        >
            <span className="relative grid place-items-center">
                <GitForkIcon className="size-3.5" aria-hidden="true" />
                {counts.live ? <span className={cn('absolute -top-0.5 -right-1 size-1.5 rounded-full', counts.waiting ? 'bg-warning' : 'bg-info')} aria-hidden="true" /> : null}
            </span>
            <span className="hidden lg:inline">Sub-agents</span>
            {counts.total ? <span className="text-xs tabular-nums text-muted-foreground">{counts.live ? `${counts.live} live` : counts.total}</span> : null}
        </Button>
    );
}

function NewAgentForm({ conversationId, onStarted, onCancel }: { conversationId: string; onStarted: () => void; onCancel: () => void }) {
    const queryClient = useQueryClient();
    const [instruction, setInstruction] = useState('');
    const [project, setProject] = useState('');
    const [repository, setRepository] = useState('');
    const [errors, setErrors] = useState<AgentStartErrors | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const instructionId = useId();
    const projectId = useId();
    const repositoryId = useId();
    const field = useRef<HTMLTextAreaElement>(null);
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled: true, staleTime: 60_000 });

    useEffect(() => {
        instructionRefocus(field);
    }, []);

    const start = useMutation(
        orpc.assistant.startAgent.mutationOptions({
            onSuccess: (data) => {
                queryClient.setQueryData(orpc.assistant.agents.queryKey({ input: { conversationId } }), (old: { agents: SubAgent[] } | undefined) => ({
                    agents: [data.agent, ...(old?.agents ?? []).filter((entry) => entry.jobId !== data.agent.jobId)],
                }));
                setInstruction('');
                setProject('');
                setRepository('');
                onStarted();
            },
            onError: (error) => setFailure(error.message),
            onSettled: () => {
                void queryClient.invalidateQueries({ queryKey: orpc.assistant.agents.queryKey({ input: { conversationId } }) });
            },
        }),
    );

    const projects = (scopes.data?.scopes ?? []).filter((scope) => scope.kind === 'project');
    const repositories = (scopes.data?.scopes ?? []).filter((scope) => scope.kind === 'repository');

    const submit = () => {
        const problem = validateAgentStart({ instruction, project, repository });
        setErrors(problem);
        setFailure(null);
        if (problem || start.isPending) return;
        start.mutate({
            conversationId,
            instruction: instruction.trim(),
            ...(project.trim() ? { project: project.trim() } : {}),
            ...(repository.trim() ? { repository: repository.trim() } : {}),
        });
    };

    return (
        <form
            className="grid gap-2 rounded-xl border bg-background/70 p-2.5"
            onSubmit={(event) => {
                event.preventDefault();
                submit();
            }}
            aria-label="New sub-agent"
        >
            <div className="grid gap-1">
                <label htmlFor={instructionId} className="text-xs font-medium">What should it do?</label>
                <Textarea
                    id={instructionId}
                    ref={field}
                    value={instruction}
                    onChange={(event) => setInstruction(event.target.value)}
                    placeholder="Describe the task, the repository and what “done” means…"
                    rows={3}
                    maxLength={MAX_AGENT_INSTRUCTION}
                    className="min-h-0 resize-none text-xs"
                    aria-invalid={Boolean(errors?.instruction)}
                    disabled={start.isPending}
                />
                {errors?.instruction ? <p className="text-xs text-destructive" role="alert">{errors.instruction}</p> : null}
                <p className="text-right text-[11px] text-muted-foreground tabular-nums">{instruction.length.toLocaleString('en')}/{MAX_AGENT_INSTRUCTION.toLocaleString('en')}</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <div className="grid gap-1">
                    <label htmlFor={projectId} className="text-[11px] text-muted-foreground">Project (optional)</label>
                    <select
                        id={projectId}
                        value={project}
                        onChange={(event) => setProject(event.target.value)}
                        className="h-8 w-full rounded-md border bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        <option value="">No particular project</option>
                        {projects.map((scope) => <option key={scope.id} value={scope.label}>{scope.label}</option>)}
                    </select>
                </div>
                <div className="grid gap-1">
                    <label htmlFor={repositoryId} className="text-[11px] text-muted-foreground">Repository (optional)</label>
                    <select
                        id={repositoryId}
                        value={repository}
                        onChange={(event) => setRepository(event.target.value)}
                        className="h-8 w-full rounded-md border bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        <option value="">No particular repository</option>
                        {repositories.map((scope) => <option key={scope.id} value={scope.label}>{scope.label}</option>)}
                    </select>
                </div>
            </div>
            {errors?.project || errors?.repository ? <p className="text-xs text-destructive" role="alert">{errors.project ?? errors.repository}</p> : null}
            {failure ? <Notice tone="err" title="Could not start the sub-agent">{failure}</Notice> : null}
            <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">It works on its own and reports back here.</p>
                <span className="flex items-center gap-1">
                    <Button type="button" size="xs" variant="ghost" onClick={onCancel} disabled={start.isPending}>Cancel</Button>
                    <Button type="submit" size="xs" disabled={start.isPending || !instruction.trim()}>
                        <PlusIcon />{start.isPending ? 'Starting…' : 'Start'}
                    </Button>
                </span>
            </div>
        </form>
    );
}

function instructionRefocus(ref: { current: HTMLTextAreaElement | null }) {
    requestAnimationFrame(() => ref.current?.focus());
}

function AgentGroupSection({ group, agents, conversationId }: { group: AgentGroup; agents: SubAgent[]; conversationId: string }) {
    if (!agents.length) return null;
    const label = AGENT_GROUPS.find((entry) => entry.key === group)?.label ?? group;
    return (
        <section className="grid gap-1.5" aria-label={label}>
            <h3 className="flex items-center gap-1.5 px-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                {label}
                <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums">{agents.length}</span>
            </h3>
            {agents.map((agent) => <AgentCard key={agent.jobId} agent={agent} conversationId={conversationId} />)}
        </section>
    );
}

/** Header, empty state, new-agent form and grouped cards. Shared by the desktop rail and the mobile sheet. */
function SubAgentsPanel({ view, onCollapse }: { view: SubAgentsView; onCollapse?: (() => void) | undefined }) {
    const [formOpen, setFormOpen] = useState(false);
    const [boardOpen, setBoardOpen] = useState(false);
    const groups = groupAgents(view.agents);
    const { counts } = view;
    const closeForm = () => setFormOpen(false);
    const openBoard = () => {
        if (view.onOpenBoard) view.onOpenBoard();
        else setBoardOpen(true);
    };

    return (
        <div className="flex h-full min-h-0 flex-col">
            <header className="flex shrink-0 items-center gap-1.5 border-b px-3 py-2">
                <UsersIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Sub-agents</h2>
                <span className="rounded-full border bg-muted/50 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground" aria-label={`${counts.total} sub-agents, ${counts.live} live`}>
                    {counts.live ? <span className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-info align-middle motion-reduce:animate-none" aria-hidden="true" /> : null}
                    {counts.live ? `${counts.live} live` : `${counts.total} total`}
                </span>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="Refresh the sub-agents" title="Refresh" onClick={view.onRefresh} disabled={view.loading || view.refreshing}>
                    <RotateCwIcon className={cn(view.refreshing && 'animate-spin')} />
                </Button>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="Open the task board" title="Task board" onClick={openBoard}>
                    <LayoutGridIcon />
                </Button>
                <Button type="button" size="xs" variant={formOpen ? 'secondary' : 'outline'} aria-label={formOpen ? 'Close the new sub-agent form' : 'New sub-agent'} aria-expanded={formOpen} title="New sub-agent" onClick={() => setFormOpen((open) => !open)}>
                    <PlusIcon />New
                </Button>
                {onCollapse ? (
                    <Button type="button" size="icon-xs" variant="ghost" aria-label="Collapse the sub-agents rail" title="Collapse" onClick={onCollapse}>
                        <ChevronRightIcon />
                    </Button>
                ) : null}
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2.5 scrollbar-thin">
                <div className="grid gap-2">
                    {formOpen ? <NewAgentForm conversationId={view.conversationId} onStarted={closeForm} onCancel={closeForm} /> : null}
                    {view.error ? (
                        <Notice tone="err" title="Could not load the sub-agents">
                            {view.error}
                            <Button type="button" size="xs" variant="outline" className="mt-2" onClick={view.onRefresh}><RotateCwIcon />Retry</Button>
                        </Notice>
                    ) : null}
                    {view.refreshing && !view.agents.length ? <p className="px-1 text-xs text-muted-foreground" role="status">Loading sub-agents…</p> : null}
                    {!view.error && !view.loading && !view.agents.length && !formOpen ? (
                        <EmptyState
                            icon={<GitForkIcon />}
                            title="No sub-agents yet"
                            action={<Button type="button" size="sm" onClick={() => setFormOpen(true)}><PlusIcon />New sub-agent</Button>}
                        >
                            A sub-agent is a job this conversation starts: it works on its own in a repository or project and reports back here. Jobs is the full history of all work; this rail only shows the ones tied to this chat.
                        </EmptyState>
                    ) : null}
                    {AGENT_GROUPS.map((entry) => <AgentGroupSection key={entry.key} group={entry.key} agents={groups[entry.key]} conversationId={view.conversationId} />)}
                </div>
            </div>
            {!view.onOpenBoard ? <SubAgentsBoard conversationId={view.conversationId} agents={view.agents} open={boardOpen} onOpenChange={setBoardOpen} /> : null}
        </div>
    );
}

/** The desktop rail: collapses to a slim strip that keeps the live count reachable. */
export function SubAgentsRail({ view, open, onOpenChange }: { view: SubAgentsView; open: boolean; onOpenChange: (open: boolean) => void }) {
    if (!open) {
        return (
            <aside className="hidden w-10 shrink-0 flex-col items-center border-l bg-muted/10 py-2 xl:flex" aria-label="Sub-agents (collapsed)">
                <Button type="button" size="icon-xs" variant="ghost" aria-label="Expand the sub-agents rail" title="Sub-agents" onClick={() => onOpenChange(true)}>
                    <UsersIcon />
                </Button>
                {view.counts.live ? (
                    <span className="mt-1 rounded-full bg-info/15 px-1 py-0.5 text-[10px] font-medium text-info tabular-nums" aria-label={`${view.counts.live} live`}>
                        {view.counts.live}
                    </span>
                ) : null}
            </aside>
        );
    }
    return (
        <aside className="hidden w-72 shrink-0 flex-col border-l bg-muted/10 xl:flex 2xl:w-80" aria-label="Sub-agents">
            <SubAgentsPanel view={view} onCollapse={() => onOpenChange(false)} />
        </aside>
    );
}

/** The phone and tablet view: the same panel in a sheet, opened from the chat header. */
export function SubAgentsSheet({ view, open, onOpenChange }: { view: SubAgentsView; open: boolean; onOpenChange: (open: boolean) => void }) {
    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-md">
                <SheetHeader className="sr-only">
                    <SheetTitle>Sub-agents</SheetTitle>
                    <SheetDescription>The work this conversation started.</SheetDescription>
                </SheetHeader>
                <SubAgentsPanel view={view} />
            </SheetContent>
        </Sheet>
    );
}

export function subAgentsView(
    conversationId: string,
    query: { data: { agents: SubAgent[] } | undefined; isLoading: boolean; isError: boolean; error: Error | null; isFetching: boolean; refetch: () => unknown },
): SubAgentsView {
    const agents = query.data?.agents ?? [];
    return {
        conversationId,
        agents,
        counts: agentCounts(agents),
        loading: query.isLoading,
        error: query.isError ? (query.error?.message ?? 'The sub-agents could not be loaded.') : null,
        refreshing: query.isFetching && !query.isLoading,
        onRefresh: () => void query.refetch(),
    };
}
