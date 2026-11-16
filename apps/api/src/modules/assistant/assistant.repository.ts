import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, inArray, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import {
    agentAccessRequests,
    agentCapabilityRequests,
    agentEnvironmentRequests,
    agentJobs,
    agentKnowledgeSources,
    agentRepoAccessRequests,
    agentAssistantConversations,
    agentAssistantMessages,
    type AgentAssistantConversationRow,
    type AgentAssistantMessageRow,
    type AssistantStoredAction,
    type AssistantStoredTool,
    type AssistantStoredToolCall,
} from '@/config/drizzle/schema';

export interface NewAssistantMessage {
    role: 'user' | 'assistant' | 'tool';
    content: string;
    toolName?: string | null;
    toolCallId?: string | null;
    toolCalls?: AssistantStoredToolCall[] | null;
    actions?: AssistantStoredAction[];
    tool?: AssistantStoredTool | null;
    suggestions?: string[];
}

export interface JobStatsRow {
    started: number;
    succeeded: number;
    failed: number;
    waiting: number;
    avgSeconds: number | null;
    busiest: { project: string; count: number } | null;
}

export interface InboxCounts {
    repositoryAccess: number;
    capability: number;
    person: number;
    environment: number;
}

export interface InboxDetails {
    repositoryAccess: Array<{ repository: string; access: string; project: string; reason: string }>;
    capability: Array<{ kind: string; scope: string; reason: string }>;
    person: Array<{ login: string; attempts: number }>;
    environment: Array<{ scope: string; need: string }>;
}

/** Messages that show on screen: the person's, and the assistant's own words (not a bare request for a tool). */
const VISIBLE = sql`(role = 'user' or (role = 'assistant' and content <> ''))`;

@Injectable()
export class AssistantRepository {
    /** Last timestamp given per conversation, so rows written in the same millisecond still sort in the order they were written. */
    private readonly lastStamp = new Map<string, number>();

    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async createConversation(values: { owner: string; title: string; scope: string | null }): Promise<AgentAssistantConversationRow> {
        const [row] = await this.db.insert(agentAssistantConversations).values(values).returning();
        return row!;
    }

    /** The conversation, only when it belongs to `owner` (administrators do not read other people's). */
    async findOwned(id: string, owner: string): Promise<AgentAssistantConversationRow | null> {
        if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
        const [row] = await this.db.select().from(agentAssistantConversations).where(and(eq(agentAssistantConversations.id, id), eq(agentAssistantConversations.owner, owner))).limit(1);
        return row ?? null;
    }

    async listOwned(owner: string): Promise<Array<AgentAssistantConversationRow & { messageCount: number }>> {
        return await this.db
            .select({
                id: agentAssistantConversations.id,
                owner: agentAssistantConversations.owner,
                title: agentAssistantConversations.title,
                scope: agentAssistantConversations.scope,
                pinned: agentAssistantConversations.pinned,
                createdAt: agentAssistantConversations.createdAt,
                updatedAt: agentAssistantConversations.updatedAt,
                messageCount: sql<number>`(select count(*)::int from agent_assistant_messages where agent_assistant_messages.conversation_id = ${agentAssistantConversations.id} and ${VISIBLE})`,
            })
            .from(agentAssistantConversations)
            .where(eq(agentAssistantConversations.owner, owner))
            .orderBy(desc(agentAssistantConversations.pinned), desc(agentAssistantConversations.updatedAt))
            .limit(200);
    }

    /** The sub-agent jobs of one conversation, newest first (the target marker tells them apart from background jobs). */
    async assistantAgents(conversationId: string): Promise<Array<typeof agentJobs.$inferSelect>> {
        return await this.db
            .select()
            .from(agentJobs)
            .where(and(eq(agentJobs.originConversationId, conversationId), sql`${agentJobs.target}->>'assistantSubAgent' = 'true'`))
            .orderBy(desc(agentJobs.createdAt))
            .limit(100);
    }

    /** The person's own messages (and the assistant's words) containing every word of the query, newest first. */
    async searchOwned(owner: string, query: string, limit: number): Promise<Array<{
        conversationId: string;
        conversationTitle: string;
        messageId: string;
        role: string;
        content: string;
        createdAt: Date;
    }>> {
        const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 8);
        if (!words.length) return [];
        const escape = (word: string) => word.replace(/[\\%_]/g, (character) => `\\${character}`);
        return await this.db
            .select({
                conversationId: agentAssistantMessages.conversationId,
                conversationTitle: agentAssistantConversations.title,
                messageId: agentAssistantMessages.id,
                role: agentAssistantMessages.role,
                content: agentAssistantMessages.content,
                createdAt: agentAssistantMessages.createdAt,
            })
            .from(agentAssistantMessages)
            .innerJoin(agentAssistantConversations, eq(agentAssistantConversations.id, agentAssistantMessages.conversationId))
            .where(
                and(
                    eq(agentAssistantConversations.owner, owner),
                    or(eq(agentAssistantMessages.role, 'user'), eq(agentAssistantMessages.role, 'assistant')),
                    ...words.map((word) => ilike(agentAssistantMessages.content, `%${escape(word)}%`)),
                ),
            )
            .orderBy(desc(agentAssistantMessages.createdAt))
            .limit(limit);
    }

    async countVisible(conversationId: string): Promise<number> {
        const [row] = await this.db.select({ n: sql<number>`count(*)::int` }).from(agentAssistantMessages).where(and(eq(agentAssistantMessages.conversationId, conversationId), VISIBLE));
        return row?.n ?? 0;
    }

    async messages(conversationId: string): Promise<AgentAssistantMessageRow[]> {
        return await this.db.select().from(agentAssistantMessages).where(eq(agentAssistantMessages.conversationId, conversationId)).orderBy(asc(agentAssistantMessages.createdAt));
    }

    /** One query: the conversation (only when it belongs to `owner`) and all its messages in order. */
    async thread(id: string, owner: string): Promise<{ conversation: AgentAssistantConversationRow; messages: AgentAssistantMessageRow[] } | null> {
        if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
        const rows = await this.db
            .select({ conversation: agentAssistantConversations, message: agentAssistantMessages })
            .from(agentAssistantConversations)
            .leftJoin(agentAssistantMessages, eq(agentAssistantMessages.conversationId, agentAssistantConversations.id))
            .where(and(eq(agentAssistantConversations.id, id), eq(agentAssistantConversations.owner, owner)))
            .orderBy(asc(agentAssistantMessages.createdAt));
        if (!rows.length) return null;
        return { conversation: rows[0]!.conversation, messages: rows.flatMap((row) => (row.message ? [row.message] : [])) };
    }

    private stamp(conversationId: string): Date {
        const at = Math.max(Date.now(), (this.lastStamp.get(conversationId) ?? 0) + 1);
        this.lastStamp.set(conversationId, at);
        return new Date(at);
    }

    /** Stored in order: each message gets a timestamp after the previous one. */
    async addMessages(conversationId: string, messages: NewAssistantMessage[]): Promise<AgentAssistantMessageRow[]> {
        if (!messages.length) return [];
        const rows = await this.db
            .insert(agentAssistantMessages)
            .values(
                messages.map((message) => ({
                    conversationId,
                    role: message.role,
                    content: message.content,
                    toolName: message.toolName ?? null,
                    toolCallId: message.toolCallId ?? null,
                    toolCalls: message.toolCalls ?? null,
                    tool: message.tool ?? null,
                    actions: message.actions ?? [],
                    suggestions: message.suggestions ?? [],
                    createdAt: this.stamp(conversationId),
                })),
            )
            .returning();
        await this.db.update(agentAssistantConversations).set({ updatedAt: new Date() }).where(eq(agentAssistantConversations.id, conversationId));
        return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    }

    /** The same row, finished: the answer text the model gets, the card and the timing. Its place in the thread does not change. */
    async finishTool(id: string, values: { content: string; tool: AssistantStoredTool; actions: AssistantStoredAction[] }): Promise<void> {
        await this.db.update(agentAssistantMessages).set({ content: values.content, tool: values.tool, actions: values.actions }).where(eq(agentAssistantMessages.id, id));
    }

    /** A message and its conversation, only when the conversation belongs to `owner`. */
    async findMessageOwned(messageId: string, owner: string): Promise<{ message: AgentAssistantMessageRow; conversation: AgentAssistantConversationRow } | null> {
        if (!/^[0-9a-f-]{36}$/i.test(messageId)) return null;
        const [row] = await this.db
            .select({ message: agentAssistantMessages, conversation: agentAssistantConversations })
            .from(agentAssistantMessages)
            .innerJoin(agentAssistantConversations, eq(agentAssistantConversations.id, agentAssistantMessages.conversationId))
            .where(and(eq(agentAssistantMessages.id, messageId), eq(agentAssistantConversations.owner, owner)))
            .limit(1);
        return row ?? null;
    }

    /** Rename or pin; the conversation keeps its place in time (`updatedAt` is not touched). */
    async updateConversation(id: string, owner: string, patch: { title?: string; pinned?: boolean }): Promise<AgentAssistantConversationRow | null> {
        const [row] = await this.db
            .update(agentAssistantConversations)
            .set(patch)
            .where(and(eq(agentAssistantConversations.id, id), eq(agentAssistantConversations.owner, owner)))
            .returning();
        return row ?? null;
    }

    /** The automatic title replaces the placeholder only while the title still is the placeholder (a rename wins). */
    async replaceTitleIf(id: string, expected: string, title: string): Promise<boolean> {
        const rows = await this.db
            .update(agentAssistantConversations)
            .set({ title })
            .where(and(eq(agentAssistantConversations.id, id), eq(agentAssistantConversations.title, expected)))
            .returning({ id: agentAssistantConversations.id });
        return rows.length > 0;
    }

    async setFeedback(messageId: string, value: 'up' | 'down' | null, reason?: string | null): Promise<void> {
        if (!value) {
            await this.db.update(agentAssistantMessages).set({ feedback: null }).where(eq(agentAssistantMessages.id, messageId));
            return;
        }
        const why = reason?.trim().slice(0, 500);
        // Existing rows hold a bare `up`/`down`; a reason is kept next to it in the same text column.
        await this.db.update(agentAssistantMessages).set({ feedback: why ? JSON.stringify({ value, reason: why }) : value }).where(eq(agentAssistantMessages.id, messageId));
    }

    async deleteMessages(ids: string[]): Promise<void> {
        if (!ids.length) return;
        await this.db.delete(agentAssistantMessages).where(inArray(agentAssistantMessages.id, ids));
    }

    /** Copy a conversation up to (and including) one message into a new one owned by the same person. */
    async branch(messageId: string, owner: string, title?: string): Promise<{ conversation: AgentAssistantConversationRow; messages: AgentAssistantMessageRow[] } | null> {
        const found = await this.findMessageOwned(messageId, owner);
        if (!found) return null;
        const thread = await this.thread(found.conversation.id, owner);
        if (!thread) return null;
        const at = thread.messages.findIndex((message) => message.id === messageId);
        if (at < 0) return null;
        const conversation = await this.createConversation({
            owner,
            title: (title?.trim() || `${thread.conversation.title} (branch)`).slice(0, 120),
            scope: thread.conversation.scope,
        });
        const copied = thread.messages.slice(0, at + 1).map((message) => ({
            role: message.role as 'user' | 'assistant' | 'tool',
            content: message.content,
            toolName: message.toolName,
            toolCallId: message.toolCallId,
            toolCalls: message.toolCalls,
            tool: message.tool,
            actions: message.actions,
            suggestions: message.suggestions,
        }));
        await this.addMessages(conversation.id, copied);
        return await this.thread(conversation.id, owner);
    }

    // ------------------------------------------------------------ platform numbers
    /** Jobs created since `since`: counts by outcome and the average run time (one query), and the busiest project (a second). */
    async jobStats(since: Date): Promise<JobStatsRow> {
        const [row] = await this.db
            .select({
                started: sql<number>`count(*)::int`,
                succeeded: sql<number>`(count(*) filter (where ${agentJobs.state} = 'SUCCEEDED'))::int`,
                failed: sql<number>`(count(*) filter (where ${agentJobs.state} in ('FAILED', 'TIMED_OUT')))::int`,
                waiting: sql<number>`(count(*) filter (where ${agentJobs.state} = 'WAITING_FOR_INPUT'))::int`,
                avgSeconds: sql<number | null>`avg(extract(epoch from (${agentJobs.finishedAt} - ${agentJobs.startedAt}))) filter (where ${agentJobs.finishedAt} is not null and ${agentJobs.startedAt} is not null)`,
            })
            .from(agentJobs)
            .where(gte(agentJobs.createdAt, since));
        const project = sql<string>`coalesce(${agentJobs.sourceScope}, ${agentJobs.repositoryFullName})`;
        const [busiest] = await this.db
            .select({ project, count: sql<number>`count(*)::int` })
            .from(agentJobs)
            .where(gte(agentJobs.createdAt, since))
            .groupBy(project)
            .orderBy(desc(sql`count(*)`))
            .limit(1);
        return {
            started: row?.started ?? 0,
            succeeded: row?.succeeded ?? 0,
            failed: row?.failed ?? 0,
            waiting: row?.waiting ?? 0,
            avgSeconds: row?.avgSeconds === null || row?.avgSeconds === undefined ? null : Number(row.avgSeconds),
            busiest: busiest ? { project: busiest.project, count: busiest.count } : null,
        };
    }

    async inboxCounts(): Promise<InboxCounts> {
        const count = async (query: Promise<Array<{ n: number }>>): Promise<number> => (await query)[0]?.n ?? 0;
        const [repositoryAccess, capability, person, environment] = await Promise.all([
            count(this.db.select({ n: sql<number>`count(*)::int` }).from(agentRepoAccessRequests).where(eq(agentRepoAccessRequests.status, 'pending'))),
            count(this.db.select({ n: sql<number>`count(*)::int` }).from(agentCapabilityRequests).where(eq(agentCapabilityRequests.status, 'pending'))),
            count(this.db.select({ n: sql<number>`count(*)::int` }).from(agentAccessRequests)),
            count(this.db.select({ n: sql<number>`count(*)::int` }).from(agentEnvironmentRequests).where(eq(agentEnvironmentRequests.status, 'open'))),
        ]);
        return { repositoryAccess, capability, person, environment };
    }

    /** The newest few of each kind (administrators only). */
    async inboxDetails(limit = 8): Promise<InboxDetails> {
        const [access, capability, people, environment] = await Promise.all([
            this.db.select().from(agentRepoAccessRequests).where(eq(agentRepoAccessRequests.status, 'pending')).orderBy(desc(agentRepoAccessRequests.createdAt)).limit(limit),
            this.db.select().from(agentCapabilityRequests).where(eq(agentCapabilityRequests.status, 'pending')).orderBy(desc(agentCapabilityRequests.createdAt)).limit(limit),
            this.db.select().from(agentAccessRequests).orderBy(desc(agentAccessRequests.lastRequestedAt)).limit(limit),
            this.db.select().from(agentEnvironmentRequests).where(eq(agentEnvironmentRequests.status, 'open')).orderBy(desc(agentEnvironmentRequests.createdAt)).limit(limit),
        ]);
        return {
            repositoryAccess: access.map((r) => ({ repository: r.repository, access: r.access, project: r.sourceScope, reason: r.reason })),
            capability: capability.map((r) => ({ kind: r.kind, scope: r.scope, reason: r.reason })),
            person: people.map((r) => ({ login: r.login, attempts: r.attempts })),
            environment: environment.map((r) => ({ scope: r.scope, need: r.need })),
        };
    }

    /** Knowledge sources the conversation may use: the organisation's and its project's. */
    async knowledgeSources(scopes: string[]): Promise<Array<{ name: string; kind: string; scope: string; status: string; live: boolean; enabled: boolean; lastSyncAt: Date | null; error: string | null }>> {
        return await this.db
            .select({ name: agentKnowledgeSources.name, kind: agentKnowledgeSources.kind, scope: agentKnowledgeSources.scope, status: agentKnowledgeSources.status, live: agentKnowledgeSources.live, enabled: agentKnowledgeSources.enabled, lastSyncAt: agentKnowledgeSources.lastSyncAt, error: agentKnowledgeSources.error })
            .from(agentKnowledgeSources)
            .where(inArray(agentKnowledgeSources.scope, scopes))
            .orderBy(asc(agentKnowledgeSources.name))
            .limit(50);
    }

    /** Tool rows left `running` (a crash, or a run that ended abruptly) become errors. Without a conversation: all of them. */
    async closeRunning(conversationId?: string): Promise<void> {
        const running = sql`${agentAssistantMessages.role} = 'tool' and ${agentAssistantMessages.tool}->>'status' = 'running'`;
        await this.db
            .update(agentAssistantMessages)
            .set({ tool: sql`jsonb_set(jsonb_set(${agentAssistantMessages.tool}, '{status}', '"error"'), '{error}', '"Interrupted before it finished."')` })
            .where(conversationId ? and(eq(agentAssistantMessages.conversationId, conversationId), running) : running);
    }

    async remove(id: string, owner: string): Promise<boolean> {
        this.lastStamp.delete(id);
        const conversation = await this.findOwned(id, owner);
        if (!conversation) return false;
        await this.db.delete(agentAssistantMessages).where(eq(agentAssistantMessages.conversationId, id));
        await this.db.delete(agentAssistantConversations).where(eq(agentAssistantConversations.id, id));
        return true;
    }
}
