import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowLeftIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { toast } from '@/components/app/kit';
import { ConversationList } from '@/components/assistant/conversation-list';
import { AssistantThread } from '@/components/assistant/thread';
import { downloadTextFile } from '@/components/assistant/download';
import { client, invalidateRouters, orpc } from '@/lib/api';
import { cleanAsk, conversationTitle, exportFilename, readLastConversation, rememberConversation, scopeName } from '@/lib/assistant';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface ChatSearch {
    c?: string;
    ask?: string;
}

export const Route = createFileRoute('/chat')({
    head: () => ({ meta: [{ title: 'Assistant · Agent Platform' }] }),
    validateSearch: (search: Record<string, unknown>): ChatSearch => {
        const ask = cleanAsk(search.ask);
        return {
            ...(typeof search.c === 'string' && search.c ? { c: search.c } : {}),
            ...(ask ? { ask } : {}),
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
    const conversationId = search.c ?? null;
    const showThread = Boolean(conversationId) || fresh;

    const conversations = useQuery({
        ...orpc.assistant.conversations.queryOptions({ input: {} }),
        enabled: ready,
        refetchInterval: (query) => (query.state.data?.conversations.some((entry) => entry.busy) ? 3000 : false),
    });
    const list = conversations.data?.conversations ?? [];

    // Come back to the conversation the panel was using when no address names one.
    useEffect(() => {
        if (mounted && !search.c && !search.ask && window.matchMedia('(min-width: 768px)').matches) {
            const last = readLastConversation();
            if (last) void navigate({ to: '/chat', search: { c: last }, replace: true });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mounted]);

    const open = (id: string) => {
        setFresh(false);
        setThread((value) => value + 1);
        void navigate({ to: '/chat', search: { c: id } });
    };
    const startNew = () => {
        rememberConversation(null);
        setFresh(true);
        setThread((value) => value + 1);
        void navigate({ to: '/chat', search: {} });
    };
    const back = () => {
        setFresh(false);
        void navigate({ to: '/chat', search: {} });
    };

    const remove = useMutation(
        orpc.assistant.remove.mutationOptions({
            onSuccess: (_data, variables) => {
                toast.success('Conversation deleted');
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
            onSuccess: () => void invalidateRouters(queryClient, 'assistant'),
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

    const current = list.find((entry) => entry.id === conversationId);

    return (
        <div className="grid h-[calc(100dvh-7rem)] min-h-[28rem] overflow-hidden rounded-xl border bg-card md:h-[calc(100dvh-5.5rem)] md:grid-cols-[18rem_minmax(0,1fr)]">
            <aside className={cn('min-h-0 flex-col border-r bg-muted/20', showThread ? 'hidden md:flex' : 'flex')}>
                <ConversationList
                    list={list}
                    loading={!ready || conversations.isLoading}
                    error={conversations.isError ? conversations.error.message : null}
                    activeId={conversationId}
                    onOpen={open}
                    onNew={startNew}
                    onDelete={(id) => remove.mutate({ conversationId: id })}
                    onRename={(id, title) => rename.mutate({ conversationId: id, title })}
                    onPin={(id, pinned) => pin.mutate({ conversationId: id, pinned })}
                    onExport={(id) => exportMarkdown.mutate(id)}
                />
            </aside>

            <section className={cn('min-h-0 min-w-0 flex-col', showThread ? 'flex' : 'hidden md:flex')}>
                <div className="flex items-center gap-2 border-b px-3 py-2">
                    <Button size="icon" variant="ghost" className="md:hidden" onClick={back} aria-label="Back to the conversations"><ArrowLeftIcon /></Button>
                    <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{current ? conversationTitle(current.title) : 'New conversation'}</p>
                        {current?.busy ? <p className="flex items-center gap-1.5 text-xs text-info"><span className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none" aria-hidden="true" />Working…</p> : current?.scope ? <p className="truncate text-xs text-muted-foreground">{scopeName(current.scope)}</p> : null}
                    </div>
                    <Link to="/plugins" className="hidden text-xs text-muted-foreground underline underline-offset-4 lg:inline">AI providers</Link>
                </div>
                <div className="min-h-0 flex-1">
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
                        />
                    ) : null}
                </div>
            </section>
        </div>
    );
}
