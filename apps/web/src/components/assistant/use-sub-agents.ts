import { useQuery } from '@tanstack/react-query';
import { orpc } from '@/lib/api';
import { hasLiveAgents, type SubAgent } from '@/lib/assistant-agent';
import { useAuth } from '@/lib/auth';

/**
 * The sub-agents of one conversation, shared by the rail, the mobile sheet and the header count.
 * Polls every 3s while anything is still moving and stops as soon as every agent is terminal.
 */
export function useSubAgents(conversationId: string | null, whileBusy = false) {
    const { isMember } = useAuth();
    const query = useQuery({
        ...orpc.assistant.agents.queryOptions({ input: { conversationId: conversationId ?? '' } }),
        enabled: isMember && Boolean(conversationId),
        refetchInterval: (input) => (whileBusy || hasLiveAgents(input.state.data?.agents ?? []) ? 3000 : false),
    });
    return { ...query, agents: (query.data?.agents ?? []) as SubAgent[] };
}
