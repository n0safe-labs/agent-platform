import { GitForkIcon } from 'lucide-react';
import { inlineAgentCards, type SubAgent } from '@/lib/assistant-agent';
import { AgentCard } from './agent-card';

/**
 * The sub-agents of this conversation, inline in the thread: their own messages, reasoning and tool calls appear here
 * while they work. Finished agents stay for a couple of minutes, then fall away.
 */
export function InlineAgentProgress({ agents, conversationId }: { agents: SubAgent[]; conversationId: string }) {
    const selected = inlineAgentCards(agents);
    if (!selected.length) return null;
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    return (
        <section className="grid gap-1.5" aria-label="Sub-agent progress">
            <header className="flex items-center gap-1.5 text-xs font-medium text-info">
                <GitForkIcon className="size-3.5" aria-hidden="true" />
                <span className="flex-1">Sub-agents</span>
                <span className="text-[11px] font-normal text-muted-foreground tabular-nums">{agents.length} in this conversation</span>
            </header>
            {selected.map((card) => {
                const agent = byId.get(card.id);
                return agent ? <AgentCard key={agent.id} agent={agent} conversationId={conversationId} /> : null;
            })}
        </section>
    );
}
