import { useEffect, useState } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { MessageSquarePlusIcon, SparklesIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { AssistantThread } from '@/components/assistant/thread';
import { pageContext, readLastConversation, rememberConversation } from '@/lib/assistant';

/** The floating "Ask" button and Ctrl/Cmd+K: the assistant on every page, sharing the last conversation with /chat. */
export function AssistantPanel() {
    const location = useLocation();
    const onChat = location.pathname.startsWith('/chat');
    const [open, setOpen] = useState(false);
    const [conversationId, setConversationId] = useState<string | null>(null);
    const [thread, setThread] = useState(0);

    // Read the shared conversation each time the panel opens (the chat page may have moved on).
    useEffect(() => {
        if (open) setConversationId(readLastConversation());
    }, [open]);

    useEffect(() => {
        if (onChat) setOpen(false);
    }, [onChat]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
            if (onChat) return;
            event.preventDefault();
            setOpen((value) => !value);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onChat]);

    const startNew = () => {
        rememberConversation(null);
        setConversationId(null);
        setThread((value) => value + 1);
    };

    return (
        <>
            {onChat ? null : (
                <Button
                    type="button"
                    size="lg"
                    className="fixed right-4 bottom-4 z-40 rounded-full shadow-lg"
                    aria-label="Ask the assistant"
                    title="Ask the assistant (Ctrl+K)"
                    onClick={() => setOpen(true)}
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
                            <span>Ask from any page.</span>
                            <Link to="/chat" search={conversationId ? { c: conversationId } : {}} className="underline underline-offset-4" onClick={() => setOpen(false)}>Open full page</Link>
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
                        />
                    </div>
                </SheetContent>
            </Sheet>
        </>
    );
}
