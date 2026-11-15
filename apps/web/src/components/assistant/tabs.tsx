import { useRef } from 'react';
import { PlusIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { cn } from '@/lib/utils';

export interface ConversationTab {
    id: string;
    title: string;
    busy: boolean;
}

export interface ConversationTabsProps {
    tabs: ConversationTab[];
    activeId: string | null;
    onOpen: (id: string) => void;
    onClose: (id: string) => void;
    onNew: () => void;
}

/** Open conversations as a tab strip: switch, close, or start another. Scrolls sideways when it is full, also on a phone. */
export function ConversationTabs({ tabs, activeId, onOpen, onClose, onNew }: ConversationTabsProps) {
    const refs = useRef<Array<HTMLButtonElement | null>>([]);
    if (!tabs.length) return null;
    const focusTab = (index: number) => {
        if (!tabs.length) return;
        const next = (index + tabs.length) % tabs.length;
        const tab = tabs[next];
        if (!tab) return;
        refs.current[next]?.focus();
        onOpen(tab.id);
    };
    return (
        <div className="sticky top-0 z-20 flex shrink-0 items-center gap-1 border-b bg-muted/30 px-1.5 py-1" role="tablist" aria-label="Open conversations">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
                {tabs.map((tab, index) => {
                    const active = tab.id === activeId;
                    return (
                        <div key={tab.id} className={cn('group/tab flex h-7 max-w-48 shrink-0 items-center rounded-md border border-transparent transition-colors', active ? 'border-border bg-background shadow-xs' : 'hover:bg-muted')}>
                            <button
                                ref={(node) => {
                                    refs.current[index] = node;
                                }}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                tabIndex={active ? 0 : -1}
                                title={tab.title}
                                className="flex min-w-0 items-center gap-1.5 rounded-md py-1 pr-1 pl-2 text-xs focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                                onClick={() => onOpen(tab.id)}
                                onKeyDown={(event) => {
                                    if (event.key === 'ArrowRight') {
                                        event.preventDefault();
                                        focusTab(index + 1);
                                    } else if (event.key === 'ArrowLeft') {
                                        event.preventDefault();
                                        focusTab(index - 1);
                                    } else if (event.key === 'Home') {
                                        event.preventDefault();
                                        focusTab(0);
                                    } else if (event.key === 'End') {
                                        event.preventDefault();
                                        focusTab(tabs.length - 1);
                                    }
                                }}
                            >
                                {tab.busy ? <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-label="Working" /> : null}
                                <span className={cn('max-w-36 truncate', active ? 'font-medium text-foreground' : 'text-muted-foreground')}>{tab.title}</span>
                            </button>
                            <button
                                type="button"
                                className="mr-0.5 grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                                aria-label={`Close ${tab.title}`}
                                title="Close this tab"
                                onClick={() => onClose(tab.id)}
                            >
                                <XIcon className="size-3" aria-hidden="true" />
                            </button>
                        </div>
                    );
                })}
            </div>
            <Button type="button" size="icon-xs" variant="ghost" className="shrink-0" aria-label="New conversation" title="New conversation (Ctrl+Shift+O)" onClick={onNew}>
                <PlusIcon />
            </Button>
        </div>
    );
}
