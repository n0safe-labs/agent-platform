import { useEffect, useRef, useState } from 'react';
import { DownloadIcon, MessageSquarePlusIcon, MoreHorizontalIcon, PencilIcon, PinIcon, PinOffIcon, SearchIcon, SparklesIcon, Trash2Icon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { ConfirmDialog, Notice } from '@/components/app/kit';
import { conversationTitle, filterConversations, groupConversations, highlightTerms, scopeName } from '@/lib/assistant';
import { sortConversations } from '@/lib/assistant-conversations';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { AssistantConversation } from './cards/types';

export interface ConversationListProps {
    list: AssistantConversation[];
    loading: boolean;
    error: string | null;
    activeId: string | null;
    onOpen: (id: string) => void;
    onNew: () => void;
    onDelete: (id: string) => void;
    onRename: (id: string, title: string) => void;
    onPin: (id: string, pinned: boolean) => void;
    onExport: (id: string) => void;
    /** Conversations with something new since they were last read. */
    unread?: ReadonlySet<string> | undefined;
    /** Move to the next (1) or previous (-1) conversation from the keyboard. */
    onMove?: ((delta: number) => void) | undefined;
}

interface RowProps {
    entry: AssistantConversation;
    active: boolean;
    editing: boolean;
    /** Something new since it was last read. */
    unread: boolean;
    /** What the person searched, so the match shows in the title. */
    query: string;
    onOpen: () => void;
    onStartRename: () => void;
    onStopRename: () => void;
    onRename: (title: string) => void;
    onPin: () => void;
    onExport: () => void;
    onDelete: () => void;
}

/** The title as an input: Enter saves, Escape or leaving it keeps the old title. */
function RenameInput({ initial, onSave, onCancel }: { initial: string; onSave: (title: string) => void; onCancel: () => void }) {
    const [value, setValue] = useState(initial);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        input.current?.focus();
        input.current?.select();
    }, []);
    return (
        <input
            ref={input}
            value={value}
            maxLength={120}
            aria-label="Conversation title"
            className="h-7 w-full rounded-md border bg-background px-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onChange={(event) => setValue(event.target.value)}
            onBlur={onCancel}
            onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    const title = value.trim();
                    if (title && title !== initial.trim()) onSave(title);
                    else onCancel();
                } else if (event.key === 'Escape') {
                    event.preventDefault();
                    onCancel();
                }
            }}
        />
    );
}

function Row({ entry, active, editing, unread, query, onOpen, onStartRename, onStopRename, onRename, onPin, onExport, onDelete }: RowProps) {
    const project = scopeName(entry.scope);
    const title = conversationTitle(entry.title);
    const meta = (
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {project ? `${project} · ` : ''}
            <span title={entry.updatedAt}>{relativeTime(entry.updatedAt)}</span>
        </span>
    );
    const dot = (
        <span className="mt-1.5 grid size-2 shrink-0 place-items-center">
            {entry.busy ? <span className="size-2 animate-pulse rounded-full bg-info motion-reduce:animate-none" role="img" aria-label="Working" /> : unread ? <span className="size-2 rounded-full bg-primary" role="img" aria-label="Unread" /> : null}
        </span>
    );
    return (
        <li className="group relative">
            {editing ? (
                <div className={cn('flex items-start gap-2 rounded-lg px-3 py-2', active && 'bg-muted')}>
                    {dot}
                    <span className="min-w-0 flex-1">
                        <RenameInput initial={entry.title} onCancel={onStopRename} onSave={(next) => { onStopRename(); onRename(next); }} />
                        {meta}
                    </span>
                </div>
            ) : (
                <>
                    <button
                        type="button"
                        className={cn('flex w-full items-start gap-2 rounded-lg px-3 py-2 pr-[4.5rem] text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none', active && 'bg-muted')}
                        aria-current={active ? 'true' : undefined}
                        onClick={onOpen}
                        onDoubleClick={onStartRename}
                        title="Double-click to rename"
                    >
                        {dot}
                        <span className="min-w-0 flex-1">
                            <span className="flex items-start gap-1.5">
                                <span className="line-clamp-2 min-w-0 text-sm font-medium break-words">
                                    {highlightTerms(title, query).map((part, index) => (part.match ? <mark key={index} className="rounded-sm bg-warning/25 px-0.5 text-foreground">{part.text}</mark> : part.text))}
                                </span>
                                {entry.pinned ? <PinIcon className="mt-1 size-3 shrink-0 text-muted-foreground" aria-label="Pinned" /> : null}
                            </span>
                            {meta}
                        </span>
                    </button>
                    <span className="absolute top-1.5 right-1 flex items-center">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button size="icon" variant="ghost" className="size-7 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:data-[state=open]:opacity-100" aria-label={`Actions for ${title}`}><MoreHorizontalIcon /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => window.setTimeout(onStartRename, 100)}><PencilIcon />Rename</DropdownMenuItem>
                                <DropdownMenuItem onSelect={onPin}>{entry.pinned ? <PinOffIcon /> : <PinIcon />}{entry.pinned ? 'Unpin' : 'Pin to the top'}</DropdownMenuItem>
                                <DropdownMenuItem onSelect={onExport}><DownloadIcon />Export as Markdown</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <ConfirmDialog title="Delete this conversation?" description="The messages are removed for good. Jobs it started keep running." confirmLabel="Delete" destructive onConfirm={onDelete}>
                            <Button size="icon" variant="ghost" className="size-7 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100" aria-label={`Delete ${title}`}><Trash2Icon /></Button>
                        </ConfirmDialog>
                    </span>
                </>
            )}
        </li>
    );
}

/** Conversations with a Pinned group, search, rename in place, pin, export, a busy dot per working one, and delete with confirmation. */
export function ConversationList({ list, loading, error, activeId, onOpen, onNew, onDelete, onRename, onPin, onExport, unread, onMove }: ConversationListProps) {
    const [query, setQuery] = useState('');
    const [renaming, setRenaming] = useState<string | null>(null);
    const search = useRef<HTMLInputElement>(null);
    // The chat's own shortcuts: find a conversation, start another, or step through the list, without leaving the keyboard.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                if (!onMove) return;
                event.preventDefault();
                onMove(event.key === 'ArrowDown' ? 1 : -1);
                return;
            }
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
            if (event.key.toLowerCase() === 'k' && !event.shiftKey) {
                event.preventDefault();
                search.current?.focus();
                search.current?.select();
            } else if (event.key.toLowerCase() === 'o' && event.shiftKey) {
                event.preventDefault();
                onNew();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onNew, onMove]);
    const shown = sortConversations(filterConversations(list, query));
    const { pinned, others } = groupConversations(shown);
    const working = list.filter((entry) => entry.busy).length;
    const row = (entry: AssistantConversation) => (
        <Row
            key={entry.id}
            entry={entry}
            active={entry.id === activeId}
            editing={renaming === entry.id}
            unread={Boolean(unread?.has(entry.id))}
            query={query}
            onOpen={() => onOpen(entry.id)}
            onStartRename={() => setRenaming(entry.id)}
            onStopRename={() => setRenaming(null)}
            onRename={(title) => onRename(entry.id, title)}
            onPin={() => onPin(entry.id, !entry.pinned)}
            onExport={() => onExport(entry.id)}
            onDelete={() => onDelete(entry.id)}
        />
    );
    return (
        <>
            <div className="grid gap-2.5 border-b p-3">
                <div className="flex items-center gap-2">
                    <span className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-primary/25 to-primary/5 text-primary ring-1 ring-primary/15"><SparklesIcon className="size-4" aria-hidden="true" /></span>
                    <h1 className="flex-1 text-base font-semibold tracking-tight">Assistant</h1>
                    {working ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-info"><span className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none" aria-hidden="true" />{working} working</span>
                    ) : null}
                </div>
                <Button type="button" size="sm" onClick={onNew} title="New chat (Ctrl+Shift+O)"><MessageSquarePlusIcon />New chat</Button>
                <div className="relative">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <input
                        ref={search}
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key !== 'Escape') return;
                            event.preventDefault();
                            setQuery('');
                            event.currentTarget.blur();
                        }}
                        placeholder="Search conversations  ( Ctrl+K )"
                        aria-label="Search conversations"
                        className="h-8 w-full rounded-md border bg-transparent pr-7 pl-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    />
                    {query ? (
                        <button type="button" className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-muted" aria-label="Clear the search" onClick={() => setQuery('')}><XIcon className="size-3.5" /></button>
                    ) : null}
                </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 scrollbar-thin">
                {loading ? (
                    <div className="grid gap-2 p-1" aria-busy="true"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
                ) : error ? (
                    <Notice tone="err" title="Could not load the conversations">{error}</Notice>
                ) : !list.length ? (
                    <p className="p-3 text-sm text-muted-foreground">No conversation yet. Start one with “New chat”.</p>
                ) : !shown.length ? (
                    <p className="p-3 text-sm text-muted-foreground">Nothing matches “{query}”.</p>
                ) : (
                    <div className="grid gap-2">
                        {pinned.length ? (
                            <section aria-label="Pinned conversations">
                                <h2 className="flex items-center gap-1.5 px-3 pt-1 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase"><PinIcon className="size-3" aria-hidden="true" />Pinned</h2>
                                <ul className="grid gap-0.5">{pinned.map(row)}</ul>
                            </section>
                        ) : null}
                        {others.length ? (
                            <section aria-label={pinned.length ? 'Other conversations' : 'Conversations'}>
                                {pinned.length ? <h2 className="px-3 pt-1 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Recent</h2> : null}
                                <ul className="grid gap-0.5">{others.map(row)}</ul>
                            </section>
                        ) : null}
                    </div>
                )}
            </div>
        </>
    );
}
