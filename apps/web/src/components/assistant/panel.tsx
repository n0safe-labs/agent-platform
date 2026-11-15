import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from '@tanstack/react-router';
import { HistoryIcon, MessageSquarePlusIcon, SparklesIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { AssistantThread } from '@/components/assistant/thread';
import { orpc } from '@/lib/api';
import { ASSISTANT_OPEN_EVENT, conversationTitle, jobIdFromPath, pageContext, readLastConversation, rememberConversation, scopeName, type AssistantOpenDetail } from '@/lib/assistant';
import { relativeTime } from '@/lib/format';

/**
 * The floating "Ask" button, Ctrl/Cmd+K and `openAssistant()` from anywhere: the assistant beside the page the person is on.
 * It shares the last conversation with /chat, and a prompt sent from a job starts its own conversation with that page's context.
 */
export function AssistantPanel() {
    const location = useLocation();
    const onChat = location.pathname.startsWith('/chat');
    const [open, setOpen] = useState(false);
    const [conversationId, setConversationId] = useState<string | null>(null);
    const [autoSend, setAutoSend] = useState<string | null>(null);
    const [thread, setThread] = useState(0);
    const recent = useQuery({ ...orpc.assistant.conversations.queryOptions({ input: {} }), enabled: open });

    // Read the shared conversation when the person opens the panel themselves (the chat page may have moved on).
    const openPanel = () => {
        setConversationId(readLastConversation());
        setAutoSend(null);
        setThread((value) => value + 1);
        setOpen(true);
    };

    useEffect(() => {
        if (onChat) setOpen(false);
    }, [onChat]);

    // Another part of the app asked for the assistant: keep the person on the page, open the sheet, and send if there is a prompt.
    useEffect(() => {
        const onOpen = (event: Event) => {
            const detail = (event as CustomEvent<AssistantOpenDetail>).detail ?? {};
            if (detail.prompt) {
                setConversationId(null);
                setAutoSend(detail.prompt);
            } else {
                setConversationId(detail.conversationId ?? readLastConversation());
                setAutoSend(null);
            }
            setThread((value) => value + 1);
            setOpen(true);
        };
        window.addEventListener(ASSISTANT_OPEN_EVENT, onOpen);
        return () => window.removeEventListener(ASSISTANT_OPEN_EVENT, onOpen);
    }, []);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
            if (onChat) return;
            event.preventDefault();
            if (open) setOpen(false);
            else openPanel();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onChat, open]);

    const startNew = () => {
        rememberConversation(null);
        setConversationId(null);
        setAutoSend(null);
        setThread((value) => value + 1);
    };
    const showConversation = (id: string) => {
        setAutoSend(null);
        setConversationId(id);
        setThread((value) => value + 1);
    };
    const conversations = recent.data?.conversations ?? [];
    const contextJobId = jobIdFromPath(location.pathname);

    return (
        <>
            {onChat ? null : (
                <Button
                    type="button"
                    size="lg"
                    className="fixed right-4 bottom-4 z-40 rounded-full shadow-lg"
                    aria-label="Ask the assistant"
                    title="Ask the assistant (Ctrl+K)"
                    onClick={openPanel}
                >
                    <SparklesIcon />
                    Ask
                    <kbd className="ml-1 hidden rounded border border-primary-foreground/30 px-1 text-[10px] font-normal sm:inline">Ctrl K</kbd>
                </Button>
            )}
            <Sheet open={open} onOpenChange={setOpen}>
                <SheetContent className="w-full gap-0 p-0 data-[side=right]:sm:max-w-md">
                    <SheetHeader className="border-b pr-12">
                        <SheetTitle>Assistant</SheetTitle>
                        <SheetDescription className="flex flex-wrap items-center gap-x-3">
                            {contextJobId ? (
                                <Link to="/jobs/$jobId" params={{ jobId: contextJobId }} className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-xs text-foreground" title="The assistant knows which job you are looking at">
                                    <SparklesIcon className="size-3" />This job
                                </Link>
                            ) : (
                                <span>Ask from any page.</span>
                            )}
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className="inline-flex items-center gap-1 underline underline-offset-4"><HistoryIcon className="size-3.5" />Recent</button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="start" className="w-72">
                                    <DropdownMenuLabel>Recent conversations</DropdownMenuLabel>
                                    {conversations.length ? (
                                        conversations.slice(0, 8).map((entry) => (
                                            <DropdownMenuItem key={entry.id} onSelect={() => showConversation(entry.id)}>
                                                <span className="min-w-0 flex-1">
                                                    <span className="flex items-center gap-1.5">
                                                        <span className="truncate font-medium">{conversationTitle(entry.title)}</span>
                                                        {entry.busy ? <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-label="Working" /> : null}
                                                    </span>
                                                    <span className="block truncate text-xs text-muted-foreground">{scopeName(entry.scope) || 'No project'} · {relativeTime(entry.updatedAt)}</span>
                                                </span>
                                            </DropdownMenuItem>
                                        ))
                                    ) : (
                                        <DropdownMenuItem disabled>{recent.isLoading ? 'Loading…' : 'No conversation yet'}</DropdownMenuItem>
                                    )}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem asChild>
                                        <Link to="/chat" search={conversationId ? { c: conversationId } : {}} onClick={() => setOpen(false)}>Open the full page</Link>
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                            <button type="button" className="inline-flex items-center gap-1 underline underline-offset-4" onClick={startNew}>
                                <MessageSquarePlusIcon className="size-3.5" />New conversation
                            </button>
                        </SheetDescription>
                    </SheetHeader>
                    <div className="min-h-0 flex-1">
                        <AssistantThread
                            key={thread}
                            compact
                            conversationId={conversationId}
                            onConversationId={setConversationId}
                            context={pageContext(location.pathname)}
                            autoSend={autoSend}
                            onAutoSent={() => setAutoSend(null)}
                        />
                    </div>
                </SheetContent>
            </Sheet>
        </>
    );
}
