import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateRouters, orpc } from '@/lib/api';
import { mergeMessages, mergeRewrite } from '@/lib/assistant';
import type { AssistantConversation, AssistantMessage } from './cards/types';

export interface ThreadResult {
    conversation: AssistantConversation;
    messages: AssistantMessage[];
}

/** How what the server returned fits the cached messages: added (send, decide), or replacing what an edit or regenerate dropped. */
export type ApplyHow = 'merge' | 'regenerate' | { editedId: string };

/**
 * Puts the result of a mutation into the cached `messages` of its conversation, like `send` does, so the thread updates at once.
 * `busy` forces the working state (the assistant starts in the background and polling confirms it); otherwise the server's is kept.
 */
export function useApplyResult() {
    const queryClient = useQueryClient();
    return useCallback(
        (data: ThreadResult, how: ApplyHow = 'merge', busy: boolean | null = null) => {
            queryClient.setQueryData(orpc.assistant.messages.queryKey({ input: { conversationId: data.conversation.id } }), (old: ThreadResult | undefined): ThreadResult => {
                const existing = old?.messages ?? [];
                const messages = how === 'merge' ? mergeMessages(existing, data.messages) : mergeRewrite(existing, data.messages, how === 'regenerate' ? { regenerate: true } : how);
                return { conversation: { ...data.conversation, busy: busy ?? data.conversation.busy }, messages };
            });
            void invalidateRouters(queryClient, 'assistant', 'agentJobs');
        },
        [queryClient],
    );
}
