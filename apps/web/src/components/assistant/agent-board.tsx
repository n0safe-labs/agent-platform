import { useState } from 'react';
import { ChevronDownIcon, GitForkIcon, LayoutGridIcon } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { agentBoardColumns, agentCounts, type AgentGroup, type SubAgent } from '@/lib/assistant-agent';
import { cn } from '@/lib/utils';
import { AgentCard } from './agent-card';

/**
 * A Kanban view of this conversation's sub-agents: waiting, working, done. Each column collapses, and every card
 * keeps the same actions as the rail (open, answer, message, stop) because the work is the same.
 */
export function SubAgentsBoard({ conversationId, agents, open, onOpenChange }: { conversationId: string; agents: SubAgent[]; open: boolean; onOpenChange: (open: boolean) => void }) {
    const [collapsed, setCollapsed] = useState<Partial<Record<AgentGroup, boolean>>>({});
    const columns = agentBoardColumns(agents);
    const counts = agentCounts(agents);
    const toggle = (group: AgentGroup) => setCollapsed((current) => ({ ...current, [group]: !current[group] }));

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-5xl">
                <SheetHeader className="shrink-0 border-b px-4 py-3">
                    <SheetTitle className="flex items-center gap-2 text-sm"><LayoutGridIcon className="size-4 text-muted-foreground" aria-hidden="true" />Task board</SheetTitle>
                    <SheetDescription>
                        {counts.total ? `${counts.total} sub-agent${counts.total === 1 ? '' : 's'} in this conversation: ${counts.waiting} waiting, ${counts.live - counts.waiting} working, ${counts.finished} finished.` : 'Sub-agents this conversation starts will appear here.'}
                    </SheetDescription>
                </SheetHeader>
                {agents.length ? (
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 scrollbar-thin">
                        <div className="grid gap-3 md:grid-cols-3">
                            {columns.map((column) => {
                                const isCollapsed = collapsed[column.key] === true;
                                return (
                                    <section key={column.key} className="grid content-start gap-2 rounded-xl border bg-muted/20 p-2" aria-label={column.label}>
                                        <button
                                            type="button"
                                            className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                                            aria-expanded={!isCollapsed}
                                            onClick={() => toggle(column.key)}
                                        >
                                            <ChevronDownIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', isCollapsed && '-rotate-90')} aria-hidden="true" />
                                            <span className="min-w-0 flex-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{column.label}</span>
                                            <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">{column.agents.length}</span>
                                        </button>
                                        {!isCollapsed ? (
                                            column.agents.length ? (
                                                <div className="grid gap-2">
                                                    {column.agents.map((agent) => <AgentCard key={agent.jobId} agent={agent} conversationId={conversationId} />)}
                                                </div>
                                            ) : (
                                                <p className="flex items-start gap-1.5 px-1 py-2 text-[11px] text-muted-foreground"><GitForkIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />{column.hint}</p>
                                            )
                                        ) : null}
                                    </section>
                                );
                            })}
                        </div>
                    </div>
                ) : (
                    <div className="grid flex-1 place-items-center p-6 text-center">
                        <p className="max-w-sm text-sm text-muted-foreground">No sub-agents yet. Start one from the assistant conversation or the sub-agents rail; the board then groups them by waiting, working and finished.</p>
                    </div>
                )}
                <footer className="shrink-0 border-t px-4 py-2">
                    <Button type="button" size="xs" variant="ghost" onClick={() => setCollapsed({})}>Expand every column</Button>
                </footer>
            </SheetContent>
        </Sheet>
    );
}
