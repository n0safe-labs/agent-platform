import { validateJobDraft, type AssistantCard } from '@agent-platform/api-contracts';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import type { ChatMessage } from '@agent-platform/plugin-sdk';
import type { AgentAssistantConversationRow, AgentAssistantMessageRow } from '@/config/drizzle/schema';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { actorLabel, currentPrincipal } from '@/core/auth/principal';
import { SettingsService } from '@/modules/settings/settings.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { buildSystemPrompt, runAssistantLoop, type LoopMessage, type LoopModel, type ToolOutcome } from './assistant-loop';
import { snippetAround, summarizeTool, toolError } from './assistant-helpers';
import { redactSecrets } from '@/modules/agent-jobs/safety/redaction';
import { proposalCard, toolLabel, trimArgs } from './assistant-cards';
import { TITLE_SYSTEM_PROMPT, buildMarkdown, cleanTitle, exportFilename, placeholderTitle } from './assistant-conversation';
import { AssistantToolsService, PROPOSAL_TOOLS } from './assistant-tools';
import { AssistantRepository } from './assistant.repository';
import { ReviewsService } from '@/modules/agent-jobs/services/reviews.service';

const STATUS_TTL_MS = 30_000;

export interface AssistantStatus {
    ready: boolean;
    reason: string | null;
    provider: string | null;
    model: string | null;
}

export interface ConversationView {
    id: string;
    title: string;
    scope: string | null;
    messageCount: number;
    busy: boolean;
    pinned: boolean;
    updatedAt: string;
}

export interface ToolView {
    name: string;
    label: string;
    status: 'running' | 'ok' | 'error';
    args: Record<string, unknown>;
    ms: number | null;
    card: AssistantCard | null;
    error: string | null;
}

export interface MessageView {
    id: string;
    conversationId: string;
    role: 'user' | 'assistant' | 'tool';
    content: string;
    toolName: string | null;
    tool: ToolView | null;
    actions: Array<{ kind: 'job_started' | 'message_sent' | 'environment_saved' | 'memory_saved' | 'lookup'; label: string; jobId: string | null; href: string | null }>;
    suggestions: string[];
    feedback: 'up' | 'down' | null;
    feedbackReason: string | null;
    createdAt: string;
}

/** A message the person never reads: the assistant asking for a tool, with no words of its own. */
const hidden = (row: Pick<AgentAssistantMessageRow, 'role' | 'content'>): boolean => row.role === 'assistant' && !row.content.trim();

const toolView = (row: AgentAssistantMessageRow): ToolView | null => {
    if (row.role !== 'tool') return null;
    const name = row.toolName ?? 'tool';
    // Rows from before tool cards were stored have no `tool`: they finished, and the first line says what they did.
    if (!row.tool) return { name, label: summarizeTool(row.content) || name, status: 'ok', args: {}, ms: null, card: null, error: null };
    return { name, label: row.tool.label, status: row.tool.status, args: row.tool.args ?? {}, ms: row.tool.ms, card: row.tool.card, error: row.tool.error };
};

/** The stored thumb: a bare `up`/`down`, or JSON with the reason typed with it. Unknown values mean no thumb. */
export function parseFeedback(raw: string | null | undefined): { value: 'up' | 'down' | null; reason: string | null } {
    if (raw === 'up' || raw === 'down') return { value: raw, reason: null };
    if (!raw) return { value: null, reason: null };
    try {
        const parsed = JSON.parse(raw) as { value?: unknown; reason?: unknown };
        if (parsed.value === 'up' || parsed.value === 'down') {
            const reason = typeof parsed.reason === 'string' && parsed.reason.trim() ? parsed.reason.trim().slice(0, 500) : null;
            return { value: parsed.value, reason };
        }
    } catch {
        /* not ours */
    }
    return { value: null, reason: null };
}

export const messageView = (row: AgentAssistantMessageRow): MessageView => {
    const thumb = parseFeedback(row.feedback);
    return {
        id: row.id,
        conversationId: row.conversationId,
        role: row.role === 'tool' ? 'tool' : row.role === 'assistant' ? 'assistant' : 'user',
        content: row.role === 'tool' ? summarizeTool(row.content) : row.content,
        toolName: row.toolName,
        tool: toolView(row),
        actions: row.actions,
        suggestions: row.suggestions ?? [],
        feedback: thumb.value,
        feedbackReason: thumb.reason,
        createdAt: row.createdAt.toISOString(),
    };
};

export const conversationView = (row: AgentAssistantConversationRow, messageCount: number, busy = false): ConversationView => ({ id: row.id, title: row.title, scope: row.scope, messageCount, busy, pinned: row.pinned ?? false, updatedAt: row.updatedAt.toISOString() });

/**
 * What the model API gets back from stored rows. A tool row whose request is not in the history (the result of a confirmed
 * proposal, written by the dashboard, not asked for by the model) is left out: the API rejects an answer nobody asked for.
 */
export function toChatHistory(rows: Array<Pick<AgentAssistantMessageRow, 'role' | 'content' | 'toolCalls' | 'toolCallId'>>): ChatMessage[] {
    const asked = new Set<string>();
    const out: ChatMessage[] = [];
    for (const row of rows) {
        if (row.role === 'tool') {
            if (!row.toolCallId || !asked.has(row.toolCallId)) continue;
            out.push({ role: 'tool', content: row.content, toolCallId: row.toolCallId });
        } else if (row.role === 'assistant') {
            for (const call of row.toolCalls ?? []) asked.add(call.id);
            out.push({ role: 'assistant', content: row.content, ...(row.toolCalls?.length ? { toolCalls: row.toolCalls } : {}) });
        } else out.push({ role: 'user', content: row.content });
    }
    return out;
}

/** Why a tool answer did not do what was proposed; null when it did. */
export function outcomeFailure(outcome: ToolOutcome): string | null {
    if (/^Error:/.test(outcome.text)) return outcome.text.replace(/^Error:\s*/, '').split('\n')[0]!.slice(0, 300);
    if (outcome.card?.type === 'refused') return outcome.card.reason.slice(0, 300);
    if (!outcome.actions?.length) return outcome.text.split('\n')[0]!.slice(0, 300);
    return null;
}

@Injectable()
export class AssistantService implements OnModuleInit {
    private readonly logger = new Logger(AssistantService.name);
    private picked: { at: number; status: AssistantStatus } | null = null;
    /** One run per conversation while the assistant works in the background. */
    private readonly runs = new Map<string, { controller: AbortController; done: Promise<void> }>();
    /** Proposals being decided right now (a double click must not start the work twice). */
    private readonly deciding = new Set<string>();
    /** Automatic titles in flight; they never hold up a reply. */
    private readonly titling = new Set<Promise<void>>();

    constructor(
        private readonly registry: PluginRegistry,
        private readonly tools: AssistantToolsService,
        private readonly repository: AssistantRepository,
        private readonly settings: SettingsService,
        private readonly reviews: ReviewsService,
    ) {}

    /** A restart leaves nothing running: tool rows that never finished are closed. */
    async onModuleInit(): Promise<void> {
        await this.repository.closeRunning().catch((error) => this.logger.warn(`could not close interrupted tool rows: ${sanitizeError(error).split('\n')[0]}`));
    }

    isBusy(conversationId: string): boolean {
        return this.runs.has(conversationId);
    }

    /** Resolves when the conversation has no run in progress (for tests and for `stop`). */
    async idle(conversationId: string): Promise<void> {
        await this.runs.get(conversationId)?.done;
    }

    /** Resolves when the automatic titles started so far are done (for tests). */
    async settled(): Promise<void> {
        await Promise.all([...this.titling]);
    }

    /** Which provider the assistant chats with, and whether it can right now. Cached for 30 seconds. */
    async status(): Promise<AssistantStatus> {
        if (this.picked && Date.now() - this.picked.at < STATUS_TTL_MS) return this.picked.status;
        const status = await this.pick();
        this.picked = { at: Date.now(), status };
        return status;
    }

    private async pick(preferred?: { provider?: string | undefined; model?: string | undefined }): Promise<AssistantStatus> {
        // The Settings page (or the environment) says which provider and model; empty means automatic.
        const wanted = ((await this.settings.getValue<string>('assistant.provider').catch(() => '')) || '').trim();
        const wantedModel = ((await this.settings.getValue<string>('assistant.model').catch(() => '')) || '').trim();
        const preferredId = (preferred?.provider ?? '').trim();
        const preferredModel = (preferred?.model ?? '').trim();
        const notes: string[] = [];
        const ids = [...new Set([preferredId, wanted, ...this.registry.list('agent-provider').map((entry) => entry.plugin.manifest.id)].filter(Boolean))];
        for (const id of ids) {
            try {
                const forced = id === preferredId || id === wanted;
                if (!forced && !(await this.registry.isEnabled(id))) continue;
                const { plugin, ctx } = await this.registry.agentProvider(id);
                const pid = plugin.manifest.id;
                if (!plugin.chat) {
                    notes.push(`${plugin.manifest.name} cannot hold a conversation (it only runs agents in workers)`);
                    continue;
                }
                const check = await plugin.check(ctx);
                if (!check.ready) {
                    notes.push(`${plugin.manifest.name}: ${check.detail ?? 'not ready'}`);
                    continue;
                }
                const configured = ctx.config.defaultModel;
                const model = (id === preferredId ? preferredModel : '') || (id === wanted ? wantedModel : '') || (typeof configured === 'string' ? configured : '');
                if (!model) {
                    notes.push(`${plugin.manifest.name}: no model chosen. Choose a model in Settings → Assistant, or set a default model on the provider`);
                    continue;
                }
                return { ready: true, reason: null, provider: pid, model };
            } catch (error) {
                notes.push(`${id}: ${sanitizeError(error).split('\n')[0]}`);
            }
        }
        const head = wanted ? `The provider chosen for the assistant (Settings → Assistant → provider = ${wanted}) cannot be used` : 'No enabled AI provider can run the assistant';
        return { ready: false, reason: `${head}. ${notes.join('. ')}${notes.length ? '.' : 'Enable a provider on the Plugins page (an OpenAI-compatible one such as 9router can chat).'}`, provider: null, model: null };
    }

    async conversations(): Promise<ConversationView[]> {
        const rows = await this.repository.listOwned(actorLabel());
        return rows.map((row) => conversationView(row, row.messageCount, this.runs.has(row.id)));
    }

    async messages(conversationId: string): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const thread = await this.repository.thread(conversationId, actorLabel());
        if (!thread) throw new NotFoundException('Conversation not found');
        const { conversation, messages } = thread;
        const visible = messages.filter((row) => !hidden(row));
        const count = messages.filter((row) => row.role === 'user' || (row.role === 'assistant' && row.content.trim())).length;
        return { conversation: conversationView(conversation, count, this.runs.has(conversation.id)), messages: visible.map(messageView) };
    }

    /** Start a new conversation from one of the person's messages, keeping everything before it. */
    async branch(messageId: string, title?: string): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const owner = actorLabel();
        const found = await this.repository.findMessageOwned(messageId, owner);
        if (!found) throw new NotFoundException('Message not found');
        const copied = await this.repository.branch(messageId, owner, title);
        if (!copied) throw new NotFoundException('Message not found');
        const visible = copied.messages.filter((row) => !hidden(row));
        const count = copied.messages.filter((row) => row.role === 'user' || (row.role === 'assistant' && row.content.trim())).length;
        return { conversation: conversationView(copied.conversation, count, false), messages: visible.map(messageView) };
    }

    /** Search inside the person's own conversations; never another account's, administrators included. */
    async search(query: string, limit: number): Promise<Array<{
        conversationId: string;
        conversationTitle: string;
        messageId: string;
        role: 'user' | 'assistant';
        snippet: string;
        createdAt: string;
    }>> {
        const rows = await this.repository.searchOwned(actorLabel(), query, limit);
        return rows
            .filter((row) => row.role === 'user' || row.role === 'assistant')
            .map((row) => ({
                conversationId: row.conversationId,
                conversationTitle: row.conversationTitle,
                messageId: row.messageId,
                role: row.role as 'user' | 'assistant',
                snippet: snippetAround(row.content, query),
                createdAt: row.createdAt.toISOString(),
            }));
    }

    /** Aborts the run of a conversation; the run itself stores "Stopped." and closes its tool rows. */
    async stop(conversationId: string): Promise<boolean> {
        const conversation = await this.owned(conversationId);
        const run = this.runs.get(conversation.id);
        if (!run) return false;
        run.controller.abort();
        await Promise.race([run.done, new Promise((resolve) => setTimeout(resolve, 5000))]);
        return true;
    }

    async remove(conversationId: string): Promise<boolean> {
        if (await this.repository.findOwned(conversationId, actorLabel())) this.runs.get(conversationId)?.controller.abort();
        return await this.repository.remove(conversationId, actorLabel());
    }

    private async owned(id: string): Promise<AgentAssistantConversationRow> {
        const row = await this.repository.findOwned(id, actorLabel());
        if (!row) throw new NotFoundException('Conversation not found');
        return row;
    }

    /**
     * Stores the person's message and returns at once; the assistant works in the background (see `run`). The work starts from
     * inside this call so the request's principal stays available to the tools; the actor label is also passed explicitly.
     */
    async send(input: { conversationId?: string; text: string; scope?: string; provider?: string; model?: string; harness?: string; autoAgents?: boolean; planMode?: boolean }): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const { actor, role, status } = await this.begin({ provider: input.provider, model: input.model });
        const existing = input.conversationId ? await this.owned(input.conversationId) : null;
        if (existing) this.assertIdle(existing.id);
        const conversation = existing ?? (await this.repository.createConversation({ owner: actor, title: placeholderTitle(input.text), scope: input.scope?.trim() || null }));
        const [userRow] = await this.repository.addMessages(conversation.id, [{ role: 'user', content: input.text }]);
        this.launch(conversation, actor, role, status, { harness: input.harness, autoAgents: input.autoAgents, planMode: input.planMode });
        const fresh = (await this.repository.findOwned(conversation.id, actor)) ?? conversation;
        return { conversation: conversationView(fresh, await this.repository.countVisible(conversation.id), true), messages: [messageView(userRow!)] };
    }

    private async begin(preferred?: { provider?: string | undefined; model?: string | undefined }): Promise<{ actor: string; role: 'admin' | 'viewer'; status: AssistantStatus & { provider: string } }> {
        const principal = currentPrincipal();
        const actor = actorLabel(principal);
        const role = principal?.role === 'admin' ? 'admin' : 'viewer';
        // A provider picked for the conversation is tried first; the settings remain the fallback, so sending never breaks.
        const status = preferred?.provider ? await this.pick(preferred) : await this.status();
        if (!status.ready || !status.provider) throw new ServiceUnavailableException(status.reason ?? 'The assistant is not available');
        return { actor, role, status: { ...status, provider: status.provider } };
    }

    private assertIdle(conversationId: string): void {
        if (this.runs.has(conversationId)) throw new ConflictException('The assistant is still working on the previous message of this conversation. Wait for it to finish, or stop it.');
    }

    private launch(conversation: AgentAssistantConversationRow, actor: string, role: 'admin' | 'viewer', status: AssistantStatus & { provider: string }, options: { harness?: string | undefined; autoAgents?: boolean | undefined; planMode?: boolean | undefined } = {}): void {
        const controller = new AbortController();
        const done = this.run({ conversation, actor, role, provider: status.provider, model: status.model, harness: options.harness?.trim() || null, autoAgents: options.autoAgents !== false, planMode: options.planMode === true, controller });
        this.runs.set(conversation.id, { controller, done });
        void done.finally(() => this.runs.delete(conversation.id));
    }

    async rename(conversationId: string, title: string): Promise<ConversationView> {
        const conversation = await this.owned(conversationId);
        const row = await this.repository.updateConversation(conversation.id, actorLabel(), { title: title.trim().slice(0, 120) });
        return await this.view(row ?? conversation);
    }

    async pin(conversationId: string, pinned: boolean): Promise<ConversationView> {
        const conversation = await this.owned(conversationId);
        const row = await this.repository.updateConversation(conversation.id, actorLabel(), { pinned });
        return await this.view(row ?? conversation);
    }

    private async view(row: AgentAssistantConversationRow): Promise<ConversationView> {
        return conversationView(row, await this.repository.countVisible(row.id), this.runs.has(row.id));
    }

    async feedback(messageId: string, value: 'up' | 'down' | null, reason?: string): Promise<boolean> {
        const found = await this.repository.findMessageOwned(messageId, actorLabel());
        if (!found) throw new NotFoundException('Message not found');
        if (found.message.role !== 'assistant') throw new BadRequestException('Only the assistant\'s messages can be rated');
        await this.repository.setFeedback(found.message.id, value, reason);
        return true;
    }

    /**
     * Drops the last answer (the assistant's messages and tool steps after the last message of the person) and answers again.
     * With `keepOriginal`, the answer is written in a copy of the conversation instead, so the first one is kept untouched.
     */
    async regenerate(conversationId: string, options: { provider?: string; model?: string; keepOriginal?: boolean } = {}): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const { actor, role, status } = await this.begin({ provider: options.provider, model: options.model });
        const conversation = await this.owned(conversationId);
        this.assertIdle(conversation.id);
        const rows = await this.repository.messages(conversation.id);
        let last = -1;
        rows.forEach((row, index) => {
            if (row.role === 'user') last = index;
        });
        if (last < 0) throw new BadRequestException('There is no message of yours to answer');
        if (options.keepOriginal) {
            const copy = await this.repository.branch(rows[last]!.id, actor, `${conversation.title} (another model)`);
            if (!copy) throw new NotFoundException('Message not found');
            this.launch(copy.conversation, actor, role, status);
            return await this.messages(copy.conversation.id);
        }
        await this.repository.deleteMessages(rows.slice(last + 1).map((row) => row.id));
        this.launch(conversation, actor, role, status);
        return await this.messages(conversation.id);
    }

    /** Replaces one of the person's messages: it and everything after it are dropped, the new text is stored and answered. */
    async edit(messageId: string, text: string): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const { actor, role, status } = await this.begin();
        const found = await this.repository.findMessageOwned(messageId, actor);
        if (!found) throw new NotFoundException('Message not found');
        if (found.message.role !== 'user') throw new BadRequestException('Only your own messages can be edited');
        const { conversation } = found;
        this.assertIdle(conversation.id);
        const rows = await this.repository.messages(conversation.id);
        const at = rows.findIndex((row) => row.id === found.message.id);
        await this.repository.deleteMessages(rows.slice(Math.max(0, at)).map((row) => row.id));
        await this.repository.addMessages(conversation.id, [{ role: 'user', content: text }]);
        this.launch(conversation, actor, role, status);
        return await this.messages(conversation.id);
    }

    /**
     * Confirm runs exactly the request stored with the proposal, through the same tools and caps, with the rights of the person
     * deciding. Cancel only closes the proposal. Either way the proposal card changes and the thread shows what came of it.
     */
    async decide(messageId: string, decision: 'confirm' | 'cancel'): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const principal = currentPrincipal();
        const actor = actorLabel(principal);
        const role = principal?.role === 'admin' ? 'admin' : 'viewer';
        const found = await this.repository.findMessageOwned(messageId, actor);
        if (!found) throw new NotFoundException('Proposal not found');
        const { message, conversation } = found;
        const card = message.tool?.card;
        if (message.role !== 'tool' || message.toolName !== 'propose_action' || !message.tool || card?.type !== 'proposal') throw new BadRequestException('That message is not a proposal');
        if (card.status !== 'pending') throw new ConflictException(`This proposal was already ${card.status}`);
        this.assertIdle(conversation.id);
        if (this.deciding.has(message.id)) throw new ConflictException('This proposal is being decided');
        this.deciding.add(message.id);
        const tool = message.tool;
        const close = async (next: AssistantCard, content: string) => this.repository.finishTool(message.id, { content, tool: { ...tool, card: next }, actions: message.actions });
        try {
            if (decision === 'cancel') {
                await close({ ...card, status: 'cancelled' }, 'The person cancelled this proposal. Nothing was done.');
                return await this.messages(conversation.id);
            }
            const request = tool.request;
            const allowed = request && Object.values(PROPOSAL_TOOLS).includes(request.tool);
            const began = Date.now();
            let outcome: ToolOutcome | null = null;
            let failure: string | null = null;
            if (!request || !allowed) failure = 'The proposal has no request to run';
            else {
                try {
                    outcome = await this.tools.forSend({ actor, role, scope: conversation.scope, conversationId: conversation.id }).execute(request.tool, request.args);
                    failure = outcomeFailure(outcome);
                } catch (error) {
                    failure = toolError(error);
                }
            }
            if (failure || !outcome || !request) {
                const reason = failure ?? 'it did not run';
                await close(proposalCard(card, 'failed', { error: reason }), `The person confirmed, but it could not be done: ${reason}`);
                await this.repository.addMessages(conversation.id, [{ role: 'assistant', content: `I could not do it: ${reason}.` }]);
                return await this.messages(conversation.id);
            }
            const jobId = outcome.actions?.find((action) => action.jobId)?.jobId ?? null;
            await close(proposalCard(card, 'confirmed', { jobId }), `The person confirmed and it was done: ${outcome.text.split('\n')[0]!.slice(0, 200)}`);
            await this.repository.addMessages(conversation.id, [
                {
                    role: 'tool',
                    content: outcome.text,
                    toolName: request.tool,
                    actions: outcome.actions ?? [],
                    tool: { label: toolLabel(request.tool, request.args, 'done'), status: 'ok', args: trimArgs(request.args), ms: Date.now() - began, card: outcome.card ?? null, error: null },
                },
                { role: 'assistant', content: `Done: ${outcome.actions?.[0]?.label ?? card.title}.` },
            ]);
            return await this.messages(conversation.id);
        } finally {
            this.deciding.delete(message.id);
        }
    }

    /**
     * The person edited a job draft and confirmed it: the job is created from exactly those fields, through the same review
     * service the dashboard uses. The card keeps the state so the thread says what happened.
     */
    async createJobDraft(messageId: string, fields: { repository: string; title: string; prompt: string; harness: 'review' | 'test' | 'investigate' }): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const actor = actorLabel();
        const checked = validateJobDraft(fields);
        if (!checked.ok) throw new BadRequestException(Object.values(checked.errors)[0] ?? 'The draft is not complete');
        const found = await this.repository.findMessageOwned(messageId, actor);
        if (!found) throw new NotFoundException('Draft not found');
        const { message, conversation } = found;
        if (message.role !== 'tool' || message.toolName !== 'propose_job' || !message.tool || message.tool.card?.type !== 'job_draft') throw new BadRequestException('That message is not a job draft');
        if (message.tool.card.status !== 'pending') throw new ConflictException(`This draft was already ${message.tool.card.status}`);
        this.assertIdle(conversation.id);
        const tool = message.tool;
        const draft = checked.draft;
        const close = async (card: AssistantCard, content: string, actionLabel?: string, jobId?: string) => {
            const actions = actionLabel && jobId ? [{ kind: 'job_started' as const, label: actionLabel, jobId, href: `/jobs/${jobId}` }] : message.actions;
            await this.repository.finishTool(message.id, { content, tool: { ...tool, card }, actions });
        };
        try {
            const { job, created } = await this.reviews.request(
                {
                    repository: draft.repository,
                    target: { type: 'task' },
                    mode: draft.harness,
                    instruction: `${draft.title}\n\n${draft.prompt}`.slice(0, 4000),
                },
                actor,
            );
            if (created) await this.tools.deps.jobs.attachConversation(job.id, conversation.id).catch(() => undefined);
            await close({ ...message.tool.card, status: 'created', jobId: job.id, error: null }, `Created job ${job.id}${created ? '' : ' (already running)'}.`, `Started ${draft.title}`, job.id);
            await this.repository.addMessages(conversation.id, [{ role: 'assistant', content: `Started “${draft.title}”. Follow it at /jobs/${job.id}.` }]);
            return await this.messages(conversation.id);
        } catch (error) {
            const reason = sanitizeError(error).split('\n')[0]!.slice(0, 300);
            await close({ ...message.tool.card, status: 'failed', error: reason }, `The job could not be created: ${reason}`);
            return await this.messages(conversation.id);
        }
    }

    /** A shared snapshot copied into the person's own conversations; it never talks to the model. */
    async importSnapshot(input: { title: string; scope?: string; messages: Array<{ role: 'user' | 'assistant'; content: string }> }): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
        const actor = actorLabel();
        const conversation = await this.repository.createConversation({ owner: actor, title: input.title.trim().slice(0, 120) || 'Shared conversation', scope: input.scope?.trim() || null });
        await this.repository.addMessages(
            conversation.id,
            input.messages.slice(0, 100).map((message) => ({ role: message.role, content: redactSecrets(message.content).text.slice(0, 20000) })),
        );
        return await this.messages(conversation.id);
    }

    /** The conversation as markdown, for download. */
    async exportMarkdown(conversationId: string): Promise<{ filename: string; markdown: string }> {
        const thread = await this.repository.thread(conversationId, actorLabel());
        if (!thread) throw new NotFoundException('Conversation not found');
        const { conversation, messages } = thread;
        const rows = messages.filter((row) => !hidden(row)).map((row) => ({ role: row.role, content: row.role === 'tool' ? summarizeTool(row.content) : row.content, toolName: row.toolName, tool: row.tool ?? null, createdAt: row.createdAt }));
        return { filename: exportFilename(conversation.title, conversation.createdAt), markdown: buildMarkdown({ title: conversation.title, createdAt: conversation.createdAt, rows }) };
    }

    /** A copy meant for sharing: tool steps optional, every text redacted. */
    async exportShare(conversationId: string, includeToolCalls: boolean): Promise<{ filename: string; markdown: string; redactions: number }> {
        const thread = await this.repository.thread(conversationId, actorLabel());
        if (!thread) throw new NotFoundException('Conversation not found');
        const { conversation, messages } = thread;
        let redactions = 0;
        const sharedTitle = redactSecrets(conversation.title);
        redactions += sharedTitle.total;
        const rows = messages
            .filter((row) => !hidden(row) && (includeToolCalls || row.role !== 'tool'))
            .map((row) => {
                const result = redactSecrets(row.role === 'tool' ? summarizeTool(row.content) : row.content);
                redactions += result.total;
                return { role: row.role, content: result.text, toolName: row.toolName, tool: includeToolCalls ? (row.tool ?? null) : null, createdAt: row.createdAt };
            });
        return { filename: exportFilename(`${conversation.title} (shared)`, conversation.createdAt), markdown: buildMarkdown({ title: sharedTitle.text, createdAt: conversation.createdAt, rows }), redactions };
    }

    /** The background work of one message. It never throws: whatever goes wrong becomes an assistant message. */
    private async run(input: { conversation: AgentAssistantConversationRow; actor: string; role: 'admin' | 'viewer'; provider: string; model: string | null; harness: string | null; autoAgents: boolean; planMode: boolean; controller: AbortController }): Promise<void> {
        const { conversation, actor, role, controller } = input;
        const started = Date.now();
        const sink = {
            persist: async (message: LoopMessage): Promise<string> => {
                const [row] = await this.repository.addMessages(conversation.id, [{ role: message.role, content: message.content, toolName: message.toolName ?? null, toolCallId: message.toolCallId ?? null, toolCalls: message.toolCalls ?? null, actions: message.actions, tool: message.tool ?? null, suggestions: message.suggestions ?? [] }]);
                return row!.id;
            },
            update: async (id: string, message: LoopMessage): Promise<void> => {
                await this.repository.finishTool(id, { content: message.content, tool: message.tool!, actions: message.actions });
            },
        };
        try {
            const history = toChatHistory(await this.repository.messages(conversation.id));
            const { plugin, ctx } = await this.registry.agentProvider(input.provider);
            const model: LoopModel = { chat: ({ messages, tools, signal }) => plugin.chat!(ctx, { model: input.model, messages, tools, signal }) };
            const result = await runAssistantLoop({
                model,
                tools: this.tools.forSend({ actor, role, scope: conversation.scope, conversationId: conversation.id }),
                system: buildSystemPrompt({ role, today: new Date().toISOString().slice(0, 10), scope: conversation.scope, harness: input.harness, autoAgents: input.autoAgents, planMode: input.planMode }),
                history,
                describeError: toolError,
                signal: controller.signal,
                sink,
            });
            if (!result.failed && !result.stopped) this.autoTitle({ conversation, history, reply: result.messages.filter((m) => m.role === 'assistant' && m.content.trim()).at(-1)?.content ?? '', plugin, ctx, model: input.model });
            // No job to attach a usage record to: it is logged instead.
            this.logger.log(`assistant answered ${actor}: ${result.rounds} tool round(s), ${Date.now() - started}ms${result.stopped ? ', stopped' : result.failed ? ', failed' : ''}`);
        } catch (error) {
            const reason = toolError(error);
            this.logger.warn(`assistant run failed for ${actor}: ${reason}`);
            await this.repository.addMessages(conversation.id, [{ role: 'assistant', content: `I could not finish: ${reason}.` }]).catch(() => undefined);
        } finally {
            await this.repository.closeRunning(conversation.id).catch(() => undefined);
        }
    }

    /**
     * After the first completed reply the placeholder title (the first 60 characters of the question) becomes a short title
     * written by one extra model call without tools. Best effort and in the background: any failure keeps the placeholder.
     */
    private autoTitle(input: { conversation: AgentAssistantConversationRow; history: ChatMessage[]; reply: string; plugin: { chat?: (ctx: never, input: never) => Promise<{ message: { content: string } }> } | unknown; ctx: unknown; model: string | null }): void {
        const users = input.history.filter((message) => message.role === 'user');
        const first = users[0]?.content ?? '';
        const placeholder = placeholderTitle(first);
        if (users.length !== 1 || !first.trim() || input.conversation.title !== placeholder) return;
        const task = (async () => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15_000);
            try {
                const plugin = input.plugin as { chat: (ctx: unknown, request: unknown) => Promise<{ message: { content: string } }> };
                const result = await plugin.chat(input.ctx, {
                    model: input.model,
                    messages: [
                        { role: 'system', content: TITLE_SYSTEM_PROMPT },
                        { role: 'user', content: `Person: ${first.slice(0, 500)}\n\nAssistant: ${input.reply.slice(0, 500)}` },
                    ],
                    tools: [],
                    signal: controller.signal,
                });
                const title = cleanTitle(result.message.content);
                if (title) await this.repository.replaceTitleIf(input.conversation.id, placeholder, title);
            } catch {
                // Keeps the placeholder.
            } finally {
                clearTimeout(timer);
            }
        })();
        this.titling.add(task);
        void task.finally(() => this.titling.delete(task));
    }
}
