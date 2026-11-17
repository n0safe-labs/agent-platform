import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { assistantContract } from '@agent-platform/api-contracts';
import { actorLabel } from '@/core/auth/principal';
import { AssistantAgentsService } from './assistant-agents.service';
import { AssistantService } from './assistant.service';

/**
 * The dashboard assistant. Any signed-in member may talk to it (viewers are blocked from POSTs by the default guard). A
 * conversation belongs to the person who started it: nobody else reads it, administrators included.
 */
@Controller()
export class AssistantController {
    constructor(
        private readonly assistant: AssistantService,
        private readonly agents: AssistantAgentsService,
    ) {}

    @Implement(assistantContract.status)
    status() {
        return implement(assistantContract.status).handler(async () => await this.assistant.status());
    }

    @Implement(assistantContract.conversations)
    conversations() {
        return implement(assistantContract.conversations).handler(async () => ({ conversations: await this.assistant.conversations() }));
    }

    @Implement(assistantContract.search)
    search() {
        return implement(assistantContract.search).handler(async ({ input }) => ({ hits: await this.assistant.search(input.query, input.limit) }));
    }

    @Implement(assistantContract.messages)
    messages() {
        return implement(assistantContract.messages).handler(async ({ input }) => await this.assistant.messages(input.conversationId));
    }

    @Implement(assistantContract.send)
    send() {
        return implement(assistantContract.send).handler(async ({ input }) => await this.assistant.send({ conversationId: input.conversationId, text: input.text, scope: input.scope, provider: input.provider, model: input.model, harness: input.harness, autoAgents: input.autoAgents, planMode: input.planMode }));
    }

    @Implement(assistantContract.stop)
    stop() {
        return implement(assistantContract.stop).handler(async ({ input }) => ({ stopped: await this.assistant.stop(input.conversationId) }));
    }

    @Implement(assistantContract.remove)
    remove() {
        return implement(assistantContract.remove).handler(async ({ input }) => ({ removed: await this.assistant.remove(input.conversationId) }));
    }

    @Implement(assistantContract.rename)
    rename() {
        return implement(assistantContract.rename).handler(async ({ input }) => ({ conversation: await this.assistant.rename(input.conversationId, input.title) }));
    }

    @Implement(assistantContract.pin)
    pin() {
        return implement(assistantContract.pin).handler(async ({ input }) => ({ conversation: await this.assistant.pin(input.conversationId, input.pinned) }));
    }

    @Implement(assistantContract.feedback)
    feedback() {
        return implement(assistantContract.feedback).handler(async ({ input }) => ({ ok: await this.assistant.feedback(input.messageId, input.value, input.reason) }));
    }

    @Implement(assistantContract.regenerate)
    regenerate() {
        return implement(assistantContract.regenerate).handler(async ({ input }) => await this.assistant.regenerate(input.conversationId, { provider: input.provider, model: input.model, keepOriginal: input.keepOriginal }));
    }

    @Implement(assistantContract.edit)
    edit() {
        return implement(assistantContract.edit).handler(async ({ input }) => await this.assistant.edit(input.messageId, input.text));
    }

    @Implement(assistantContract.branch)
    branch() {
        return implement(assistantContract.branch).handler(async ({ input }) => await this.assistant.branch(input.messageId, input.title));
    }

    @Implement(assistantContract.decide)
    decide() {
        return implement(assistantContract.decide).handler(async ({ input }) => await this.assistant.decide(input.messageId, input.decision));
    }

    @Implement(assistantContract.agents)
    agentsList() {
        return implement(assistantContract.agents).handler(async ({ input }) => ({ agents: await this.agents.list(input.conversationId, actorLabel()) }));
    }

    @Implement(assistantContract.startAgent)
    startAgent() {
        return implement(assistantContract.startAgent).handler(async ({ input }) => ({
            agent: await this.agents.start(input.conversationId, actorLabel(), { instruction: input.instruction, title: input.title, project: input.project, repository: input.repository }),
        }));
    }

    @Implement(assistantContract.agentTranscript)
    agentTranscript() {
        return implement(assistantContract.agentTranscript).handler(async ({ input }) => ({
            events: await this.agents.transcript(input.conversationId, input.agentId, actorLabel(), input.limit),
        }));
    }

    @Implement(assistantContract.messageAgent)
    messageAgent() {
        return implement(assistantContract.messageAgent).handler(async ({ input }) => ({ agent: await this.agents.message(input.conversationId, input.agentId, input.text, actorLabel()) }));
    }

    @Implement(assistantContract.answerAgent)
    answerAgent() {
        return implement(assistantContract.answerAgent).handler(async ({ input }) => ({ agent: await this.agents.answer(input.conversationId, input.agentId, input.answer, actorLabel()) }));
    }

    @Implement(assistantContract.stopAgent)
    stopAgent() {
        return implement(assistantContract.stopAgent).handler(async ({ input }) => ({ ok: await this.agents.stop(input.conversationId, input.agentId, input.reason, actorLabel()) }));
    }

    @Implement(assistantContract.createJobDraft)
    createJobDraft() {
        return implement(assistantContract.createJobDraft).handler(async ({ input }) => await this.assistant.createJobDraft(input.messageId, { repository: input.repository, title: input.title, prompt: input.prompt, harness: input.harness }));
    }

    @Implement(assistantContract.importSnapshot)
    importSnapshot() {
        return implement(assistantContract.importSnapshot).handler(async ({ input }) => await this.assistant.importSnapshot(input));
    }

    @Implement(assistantContract.exportMarkdown)
    exportMarkdown() {
        return implement(assistantContract.exportMarkdown).handler(async ({ input }) => await this.assistant.exportMarkdown(input.conversationId));
    }

    @Implement(assistantContract.exportShare)
    exportShare() {
        return implement(assistantContract.exportShare).handler(async ({ input }) => await this.assistant.exportShare(input.conversationId, input.includeToolCalls));
    }
}
