import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowLeftIcon, CopyIcon, DownloadIcon, LinkIcon, MenuIcon, MessageSquarePlusIcon, MoreHorizontalIcon, PencilIcon, PinIcon, PinOffIcon, Share2Icon, Trash2Icon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { toast } from '@/components/app/kit';
import { ArtifactButton } from '@/components/assistant/artifacts';
import { SubAgentsButton, SubAgentsRail, SubAgentsSheet, subAgentsView } from '@/components/assistant/agents-panel';
import { SubAgentsBoard } from '@/components/assistant/agent-board';
import { useSubAgents } from '@/components/assistant/use-sub-agents';
import { ConversationList } from '@/components/assistant/conversation-list';
import { PinnedPopover, usePinnedMessages } from '@/components/assistant/pinned';
import { ProjectMemory } from '@/components/assistant/project-memory';
import { RelatedWork } from '@/components/assistant/related-work';
import { ShareConversationDialog } from '@/components/assistant/share';
import { SharedSnapshotView } from '@/components/assistant/shared-snapshot';
import { ConversationTabs } from '@/components/assistant/tabs';
import { AssistantThread } from '@/components/assistant/thread';
import { downloadTextFile } from '@/components/assistant/download';
import { client, invalidateRouters, orpc } from '@/lib/api';
import { cleanAsk, conversationTitle, exportFilename, readLastConversation, relatedJobs, rememberConversation, scopeName } from '@/lib/assistant';
import { markSeen, readSeen, sortConversations, unreadIds, writeSeen, type SeenMap } from '@/lib/assistant-conversations';
import { artifactsFromMessages } from '@/lib/artifacts';
import { useAuth } from '@/lib/auth';
import { closeTab, openTab, readTabs, writeTabs } from '@/lib/chat-tabs';
import { cn } from '@/lib/utils';

interface ChatSearch {
    c?: string;
    ask?: string;
    /** A message to scroll to (a search hit). */
    m?: string;
    /** A read-only shared snapshot, carried in the address. */
    s?: string;
}

export const Route = createFileRoute('/chat')({
    head: () => ({ meta: [{ title: 'Assistant · Agent Platform' }] }),
    validateSearch: (search: Record<string, unknown>): ChatSearch => {
        const ask = cleanAsk(search.ask);
        return {
            ...(typeof search.c === 'string' && search.c ? { c: search.c } : {}),
            ...(typeof search.m === 'string' && search.m ? { m: search.m } : {}),
            ...(ask ? { ask } : {}),
            ...(typeof search.s === 'string' && search.s ? { s: search.s.slice(0, 48_000) } : {}),
        };
    },
    component: ChatPage,
});

function ChatPage() {
    const search = Route.useSearch();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth(mounted);
    const ready = mounted && isMember;
    // On a phone the list and the thread are two views: the thread shows once a conversation is open or a new one started.
    const [fresh, setFresh] = useState(Boolean(search.ask));
    const [thread, setThread] = useState(0);
    const [renameOpen, setRenameOpen] = useState(false);
    const [renameValue, setRenameValue] = useState('');
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    // Open conversations as tabs, remembered across visits. Read after mount so the server and the browser render the same.
    const [tabIds, setTabIds] = useState<string[]>([]);
    const [tabsReady, setTabsReady] = useState(false);
    // On a phone the conversation list slides over the thread instead of replacing it.
    const [drawerOpen, setDrawerOpen] = useState(false);
    // The right rail of sub-agents; the same panel opens as a sheet on a phone.
    const [agentsOpen, setAgentsOpen] = useState(true);
    const [agentsSheetOpen, setAgentsSheetOpen] = useState(false);
    // The Kanban board of this conversation's sub-agents; the rail and the inline cards both open it.
    const [boardOpen, setBoardOpen] = useState(false);
    // What was last read per conversation, so the list can mark the ones with something new.
    const [seen, setSeen] = useState<SeenMap>({});
    // A message to jump to, with a tick so jumping to the same one again still scrolls.
    const [focus, setFocus] = useState<{ id: string; tick: number } | null>(null);
    const conversationId = search.c ?? null;
    const showThread = Boolean(conversationId) || fresh;
    const { pins, toggle: togglePin, remove: removePin } = usePinnedMessages(conversationId);

    const conversations = useQuery({
        ...orpc.assistant.conversations.queryOptions({ input: {} }),
        enabled: ready,
        refetchInterval: (query) => (query.state.data?.conversations.some((entry) => entry.busy) ? 3000 : false),
    });
    const list = conversations.data?.conversations ?? [];
    // The same query the thread runs: React Query shares it, so the header can link the jobs this chat touched at no cost.
    const currentThread = useQuery({
        ...orpc.assistant.messages.queryOptions({ input: { conversationId: conversationId ?? '' } }),
        enabled: ready && Boolean(conversationId),
    });
    const work = useMemo(() => relatedJobs(currentThread.data?.messages ?? []), [currentThread.data]);
    const artifacts = useMemo(() => artifactsFromMessages(currentThread.data?.messages ?? []), [currentThread.data]);
    const subAgents = useSubAgents(conversationId, Boolean(currentThread.data?.conversation.busy));
    const openBoard = () => {
        setAgentsSheetOpen(false);
        setBoardOpen(true);
    };
    const agentsView = { ...subAgentsView(conversationId ?? '', subAgents), onOpenBoard: openBoard };

    useEffect(() => {
        setTabIds(readTabs());
        setTabsReady(true);
        setSeen(readSeen());
    }, []);
    useEffect(() => {
        if (tabsReady) writeTabs(tabIds);
    }, [tabsReady, tabIds]);
    useEffect(() => {
        if (tabsReady) writeSeen(seen);
    }, [tabsReady, seen]);
    // First visit: nothing is "new" yet; only conversations that change after this are marked unread.
    const seeded = useRef(false);
    useEffect(() => {
        if (seeded.current || !list.length || Object.keys(seen).length) return;
        seeded.current = true;
        setSeen(Object.fromEntries(list.map((entry) => [entry.id, entry.updatedAt])));
    }, [list, seen]);
    // Reading a conversation (or watching it update) marks it read.
    useEffect(() => {
        if (!conversationId) return;
        const entry = list.find((item) => item.id === conversationId);
        if (entry) setSeen((current) => markSeen(current, entry.id, entry.updatedAt));
    }, [conversationId, list]);
    const unread = useMemo(() => unreadIds(list, seen), [list, seen]);
    // Any conversation the address names becomes a tab, whether it was opened from the list, a link or the side panel.
    useEffect(() => {
        if (!tabsReady || !conversationId) return;
        setTabIds((ids) => {
            const next = openTab(ids, conversationId);
            return next.length === ids.length && next.every((id, index) => id === ids[index]) ? ids : next;
        });
    }, [conversationId, tabsReady]);
    useEffect(() => setFocus(null), [conversationId]);

    // Come back to the conversation the panel was using when no address names one.
    useEffect(() => {
        if (mounted && !search.c && !search.ask && !search.s && window.matchMedia('(min-width: 768px)').matches) {
            const last = readLastConversation();
            if (last) void navigate({ to: '/chat', search: { c: last }, replace: true });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mounted]);

    const open = (id: string) => {
        setFresh(false);
        setDrawerOpen(false);
        setThread((value) => value + 1);
        void navigate({ to: '/chat', search: { c: id } });
    };
    const startNew = () => {
        rememberConversation(null);
        setFresh(true);
        setDrawerOpen(false);
        setThread((value) => value + 1);
        void navigate({ to: '/chat', search: {} });
    };
    const back = () => {
        setFresh(false);
        setDrawerOpen(false);
        void navigate({ to: '/chat', search: {} });
    };
    /** Alt+Down / Alt+Up: the next or previous conversation in the list order. */
    const move = (delta: number) => {
        const ids = sortConversations(list).map((entry) => entry.id);
        if (!ids.length) return;
        const at = conversationId ? ids.indexOf(conversationId) : -1;
        const next = ids[(at + delta + ids.length) % ids.length];
        if (next) open(next);
    };
    const close = (id: string) => {
        const { tabs, next } = closeTab(tabIds, id);
        setTabIds(tabs);
        if (id !== conversationId) return;
        setFresh(false);
        if (next) void navigate({ to: '/chat', search: { c: next } });
        else {
            rememberConversation(null);
            void navigate({ to: '/chat', search: {} });
        }
    };
    /** Scroll to a pinned message, even when it is already the focused one. */
    const jumpTo = (id: string) => {
        setFocus((current) => ({ id, tick: (current?.tick ?? 0) + 1 }));
        if (conversationId) void navigate({ to: '/chat', search: { c: conversationId, m: id }, replace: true });
    };

    const remove = useMutation(
        orpc.assistant.remove.mutationOptions({
            onSuccess: (_data, variables) => {
                toast.success('Conversation deleted');
                setDeleteOpen(false);
                setTabIds((ids) => closeTab(ids, variables.conversationId).tabs);
                void invalidateRouters(queryClient, 'assistant');
                if (variables.conversationId === conversationId) {
                    rememberConversation(null);
                    startNew();
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const rename = useMutation({
        ...orpc.assistant.rename.mutationOptions({
            onSuccess: () => {
                setRenameOpen(false);
                void invalidateRouters(queryClient, 'assistant');
            },
            onError: (error) => toast.error(error.message),
        }),
    });
    const pin = useMutation(
        orpc.assistant.pin.mutationOptions({
            onSuccess: (data) => {
                toast.success(data.conversation.pinned ? 'Pinned' : 'Unpinned');
                void invalidateRouters(queryClient, 'assistant');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    // The markdown is fetched on demand and handed to the browser as a file; nothing is cached.
    const exportMarkdown = useMutation({
        mutationFn: (id: string) => client.assistant.exportMarkdown({ conversationId: id }),
        onSuccess: (data, id) => downloadTextFile(exportFilename(data.filename, conversationTitle(list.find((entry) => entry.id === id)?.title ?? '')), data.markdown),
        onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not export the conversation'),
    });
    // A copy of the typed messages, without tool steps or thumbs; the server redacts it again.
    const duplicate = useMutation(
        orpc.assistant.importSnapshot.mutationOptions({
            onSuccess: (data) => {
                toast.success('Conversation duplicated');
                void invalidateRouters(queryClient, 'assistant');
                open(data.conversation.id);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const duplicateCurrent = () => {
        const messages = (currentThread.data?.messages ?? []).filter((message) => message.role !== 'tool' && message.content.trim()).map((message) => ({ role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const), content: message.content }));
        if (!current || !messages.length) return;
        duplicate.mutate({ title: `${conversationTitle(current.title)} (copy)`, ...(current.scope ? { scope: current.scope } : {}), messages });
    };

    const current = list.find((entry) => entry.id === conversationId);
    const tabViews = tabIds.map((id) => {
        const entry = list.find((item) => item.id === id);
        return { id, title: entry ? conversationTitle(entry.title) : 'New conversation', busy: Boolean(entry?.busy) };
    });
    const beginRename = () => {
        if (!current) return;
        setRenameValue(current.title);
        setRenameOpen(true);
    };

    if (search.s) return <SharedSnapshotView token={search.s} onImported={(id) => void navigate({ to: '/chat', search: { c: id } })} />;

    return (
        <div className="grid h-[calc(100dvh-5rem)] min-h-[28rem] overflow-hidden rounded-xl border bg-card md:h-[calc(100dvh-4rem)] md:grid-cols-[18rem_minmax(0,1fr)]">
            {drawerOpen ? <div className="fixed inset-0 z-30 bg-black/40 md:hidden" role="presentation" onClick={() => setDrawerOpen(false)} /> : null}
            <aside className={cn('min-h-0 flex-col border-r bg-muted/20', showThread ? 'hidden md:flex' : 'flex', drawerOpen && 'fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] bg-card shadow-xl md:static md:w-auto md:max-w-none md:bg-muted/20 md:shadow-none')}>
                <ConversationList
                    list={list}
                    loading={!ready || conversations.isLoading}
                    error={conversations.isError ? conversations.error.message : null}
                    activeId={conversationId}
                    unread={unread}
                    onMove={move}
                    onOpen={open}
                    onNew={startNew}
                    onDelete={(id) => remove.mutate({ conversationId: id })}
                    onRename={(id, title) => rename.mutate({ conversationId: id, title })}
                    onPin={(id, pinned) => pin.mutate({ conversationId: id, pinned })}
                    onExport={(id) => exportMarkdown.mutate(id)}
                />
            </aside>

            <section className={cn('min-h-0 min-w-0 flex-col', showThread ? 'flex' : 'hidden md:flex')}>
                <ConversationTabs tabs={tabViews} activeId={conversationId} onOpen={open} onClose={close} onNew={startNew} />
                <div className="flex items-center gap-1.5 border-b px-2 py-1.5 sm:gap-2 sm:px-3 sm:py-2">
                    <Button size="icon" variant="ghost" className="shrink-0 md:hidden" onClick={() => setDrawerOpen(true)} aria-label="Open the conversations"><MenuIcon /></Button>
                    <Button size="icon" variant="ghost" className="shrink-0 md:hidden" onClick={back} aria-label="Back to the conversations"><ArrowLeftIcon /></Button>
                    <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{current ? conversationTitle(current.title) : 'New conversation'}</p>
                        {current?.busy ? <p className="flex items-center gap-1.5 text-xs text-info"><span className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none" aria-hidden="true" />Working…</p> : current?.scope ? <p className="truncate text-xs text-muted-foreground">{scopeName(current.scope)}</p> : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                        {artifacts.length ? <ArtifactButton artifacts={artifacts} label={String(artifacts.length)} /> : null}
                        {/* Secondary links stay out of the way on a phone; the tab strip and the actions that matter stay reachable. */}
                        <span className="hidden items-center gap-0.5 sm:flex">
                            {current?.scope ? <ProjectMemory scope={current.scope} /> : null}
                            {conversationId ? <RelatedWork jobs={work} conversationId={conversationId} /> : null}
                        </span>
                        {conversationId ? (
                            <>
                                <SubAgentsButton counts={agentsView.counts} expanded={agentsOpen} onClick={() => setAgentsOpen((open) => !open)} className="hidden xl:inline-flex" />
                                <SubAgentsButton counts={agentsView.counts} expanded={agentsSheetOpen} onClick={() => setAgentsSheetOpen(true)} className="xl:hidden" />
                            </>
                        ) : null}
                        <Button size="icon" variant="ghost" className="shrink-0" aria-label="New conversation" title="New conversation (Ctrl+Shift+O)" onClick={startNew}><MessageSquarePlusIcon /></Button>
                        {conversationId ? <PinnedPopover pins={pins} onJump={jumpTo} onRemove={removePin} /> : null}
                        {conversationId ? (
                            <Button size="icon" variant="ghost" className="shrink-0" aria-label="Share this conversation" title="Share a redacted transcript" onClick={() => setShareOpen(true)}><Share2Icon /></Button>
                        ) : null}
                        {current ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button size="icon" variant="ghost" className="shrink-0" aria-label={`Actions for ${conversationTitle(current.title)}`}><MoreHorizontalIcon /></Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-52">
                                    <DropdownMenuItem onSelect={beginRename}><PencilIcon />Rename</DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => pin.mutate({ conversationId: current.id, pinned: !current.pinned })}>
                                        {current.pinned ? <PinOffIcon /> : <PinIcon />}{current.pinned ? 'Unpin' : 'Pin to the top'}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => exportMarkdown.mutate(current.id)}><DownloadIcon />Export as Markdown</DropdownMenuItem>
                                    <DropdownMenuItem onSelect={duplicateCurrent} disabled={duplicate.isPending}><CopyIcon />Duplicate</DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => setShareOpen(true)}><Share2Icon />Share a transcript</DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(`${window.location.origin}/chat?c=${encodeURIComponent(current.id)}`).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'))}>
                                        <LinkIcon />Copy link
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}><Trash2Icon />Delete conversation</DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem asChild><Link to="/plugins">AI providers</Link></DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : (
                            <Link to="/plugins" className="hidden text-xs text-muted-foreground underline underline-offset-4 lg:inline">AI providers</Link>
                        )}
                    </div>
                </div>
                <div className="flex min-h-0 flex-1">
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                        {ready ? (
                            <AssistantThread
                                key={thread}
                                conversationId={conversationId}
                                onConversationId={(id) => {
                                    setFresh(false);
                                    void navigate({ to: '/chat', search: { c: id }, replace: true });
                                }}
                                autoSend={search.ask ?? null}
                                onAutoSent={() => setFresh(true)}
                                focusMessageId={focus?.id ?? search.m ?? null}
                                focusTick={focus?.tick ?? 0}
                                pins={pins}
                                onTogglePin={togglePin}
                                agents={subAgents.agents}
                                onOpenBoard={openBoard}
                            />
                        ) : null}
                    </div>
                    {conversationId ? <SubAgentsRail view={agentsView} open={agentsOpen} onOpenChange={setAgentsOpen} /> : null}
                </div>
            </section>

            {conversationId ? <SubAgentsSheet view={agentsView} open={agentsSheetOpen} onOpenChange={setAgentsSheetOpen} /> : null}
            {conversationId ? <SubAgentsBoard conversationId={conversationId} agents={subAgents.agents} open={boardOpen} onOpenChange={setBoardOpen} /> : null}

            <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
                <DialogContent className="sm:max-w-sm">
                    <form
                        className="grid gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            const title = renameValue.trim();
                            if (current && title) rename.mutate({ conversationId: current.id, title });
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>Rename this conversation</DialogTitle>
                            <DialogDescription>Only the label changes; the messages stay as they are.</DialogDescription>
                        </DialogHeader>
                        <Input autoFocus value={renameValue} maxLength={120} aria-label="Conversation title" onChange={(event) => setRenameValue(event.target.value)} />
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => setRenameOpen(false)}>Cancel</Button>
                            <Button type="submit" disabled={!renameValue.trim() || rename.isPending}>Save</Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                <DialogContent className="sm:max-w-sm">
                    <DialogHeader>
                        <DialogTitle>Delete this conversation?</DialogTitle>
                        <DialogDescription>The messages are removed for good. Jobs it started keep running.</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setDeleteOpen(false)}>Cancel</Button>
                        <Button variant="destructive" disabled={!current || remove.isPending} onClick={() => current && remove.mutate({ conversationId: current.id })}>
                            <Trash2Icon />Delete
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <ShareConversationDialog
                open={shareOpen}
                onOpenChange={setShareOpen}
                title={current ? conversationTitle(current.title) : 'Conversation'}
                scope={current?.scope ? scopeName(current.scope) : null}
                messages={currentThread.data?.messages ?? []}
            />
        </div>
    );
}
