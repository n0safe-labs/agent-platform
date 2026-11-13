import type { AssistantCard } from '@agent-platform/api-contracts';
import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** A conversation with the dashboard assistant. Private to the person who started it (`owner` is the principal label). */
export const agentAssistantConversations = pgTable(
    'agent_assistant_conversations',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        owner: text('owner').notNull(),
        title: text('title').notNull(),
        /** `<platform>:<project>` the conversation is about, when the person picked one. */
        scope: text('scope'),
        /** Pinned conversations list first. */
        pinned: boolean('pinned').notNull().default(false),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({ ownerIdx: index('agent_assistant_conversations_owner_idx').on(table.owner, table.updatedAt) }),
);

export interface AssistantStoredAction {
    kind: 'job_started' | 'message_sent' | 'environment_saved' | 'memory_saved' | 'lookup';
    label: string;
    jobId: string | null;
    href: string | null;
}

export interface AssistantStoredToolCall {
    id: string;
    name: string;
    arguments: string;
}

/** A tool message as the dashboard draws it: what was called, how it went, and the card (never a secret). */
export interface AssistantStoredTool {
    label: string;
    status: 'running' | 'ok' | 'error';
    args: Record<string, unknown>;
    ms: number | null;
    card: AssistantCard | null;
    error: string | null;
    /** `propose_action` rows: the exact call to run when the person confirms (never shown to the dashboard). */
    request?: { tool: string; args: Record<string, unknown> } | null;
}

export const agentAssistantMessages = pgTable(
    'agent_assistant_messages',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        conversationId: uuid('conversation_id').notNull(),
        role: text('role').notNull(),
        content: text('content').notNull(),
        toolName: text('tool_name'),
        toolCallId: text('tool_call_id'),
        /** Assistant messages: the tool calls the model asked for. */
        toolCalls: jsonb('tool_calls').$type<AssistantStoredToolCall[]>(),
        /** Tool messages: the call as the thread shows it (status, card, timing). */
        tool: jsonb('tool').$type<AssistantStoredTool>(),
        actions: jsonb('actions').$type<AssistantStoredAction[]>().notNull().default([]),
        /** Assistant messages: short follow-ups to offer as chips. */
        suggestions: jsonb('suggestions').$type<string[]>().notNull().default([]),
        /** Assistant messages: the person's thumbs (`up` or `down`). */
        feedback: text('feedback'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
    },
    (table) => ({ conversationIdx: index('agent_assistant_messages_conversation_idx').on(table.conversationId) }),
);

export type AgentAssistantConversationRow = typeof agentAssistantConversations.$inferSelect;
export type AgentAssistantMessageRow = typeof agentAssistantMessages.$inferSelect;
