import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { AgentJobControlService } from '@/modules/agent-jobs/services/agent-job-control.service';
import { AgentJobsService } from '@/modules/agent-jobs/services/agent-jobs.service';
import { ReviewsService } from '@/modules/agent-jobs/services/reviews.service';
import { AgentJobsRepository, type AgentJob } from '@/modules/agent-jobs/repositories/agent-jobs.repository';
import { isTerminal } from '@/modules/agent-jobs/interfaces/agent-job-state';
import { AssistantRepository } from './assistant.repository';
import { mergeCandidates, resolveProject, splitScopeRef, type ProjectCandidate } from './assistant-helpers';
import { usageFromEvents } from '@/modules/costs/costs.logic';

/** A job the assistant started for one conversation: shown, messageable and answerable from the chat. */
export interface AssistantAgentView {
    id: string;
    title: string;
    state: string;
    role: string;
    repository: string | null;
    project: string | null;
    createdAt: string;
    updatedAt: string;
    lastActivity: { type: string; message: string | null; at: string } | null;
    question: string | null;
    summary: string | null;
    usage: { inputTokens: number; outputTokens: number; calls: number } | null;
}

/** Stored on the job's `target` column: what marks a job as a sub-agent of a conversation. */
export const ASSISTANT_SUB_AGENT = 'assistantSubAgent';

/** Telemetry lines that are not "something the agent did". */
const isTelemetry = (type: string): boolean => type === 'agent.span' || type.startsWith('agent.tool.') || type.startsWith('agent.turn') || type === 'agent.reasoning' || type === 'agent.usage';

export const isAssistantSubAgent = (job: Pick<AgentJob, 'target'>): boolean => (job.target as { assistantSubAgent?: unknown } | null)?.assistantSubAgent === true;

const iso = (value: Date | string): string => new Date(value).toISOString();

/** The question the agent is blocked on, from the last `agent.questions` event. */
function pendingQuestion(events: Array<{ type: string; payload: Record<string, unknown> | null }>): string | null {
    const latest = [...events].reverse().find((event) => event.type === 'agent.questions');
    const raw = latest?.payload?.questions;
    const questions = Array.isArray(raw) ? raw.filter((question): question is string => typeof question === 'string' && Boolean(question.trim())) : [];
    if (!questions.length) return null;
    const title = typeof latest?.payload?.form === 'object' && latest.payload.form && typeof (latest.payload.form as { title?: unknown }).title === 'string' ? String((latest.payload.form as { title: string }).title).trim() : '';
    return [title, ...questions.map((question, index) => `${index + 1}. ${question}`)].filter(Boolean).join('\n').slice(0, 2000);
}

/** The first lines of the agent's answer, for a live card. */
function summaryOf(job: Pick<AgentJob, 'resultSummary'>): string | null {
    const text = (job.resultSummary ?? '').trim();
    return text ? text.split('\n').slice(0, 8).join('\n').slice(0, 1200) : null;
}

/** What a sub-agent is told: answer in the chat, ask only when blocked, and never start work of its own. */
export function subAgentPrompt(instruction: string): string {
    return [
        'You are a sub-agent working for a person inside an assistant chat. Answer the request below yourself, directly and concisely: they are reading your result in the conversation.',
        'Look things up instead of asking. Ask ONE short question only when you are blocked and cannot find the answer yourself; otherwise decide and continue.',
        'Do not start reviews, tests, investigations or other jobs: explore, read and answer here.',
        '',
        `Request: ${instruction}`,
    ].join('\n');
}

/**
 * Sub-agents of the assistant: jobs that live inside one conversation. A sub-agent is an investigator task job marked on its
 * `target` and linked by `originConversationId`; only the conversation's owner may see, steer, answer or stop it.
 */
@Injectable()
export class AssistantAgentsService {
    constructor(
        private readonly registry: PluginRegistry,
        private readonly conversations: AssistantRepository,
        private readonly jobs: AgentJobsService,
        private readonly jobsRepository: AgentJobsRepository,
        private readonly control: AgentJobControlService,
        private readonly reviews: ReviewsService,
    ) {}

    /** The conversation, only when the person owns it; administrators included. */
    private async owned(conversationId: string, actor: string) {
        const conversation = await this.conversations.findOwned(conversationId, actor);
        if (!conversation) throw new NotFoundException('Conversation not found');
        return conversation;
    }

    /** One sub-agent, only when it belongs to this conversation. Another conversation's jobs are never touched. */
    private async agent(conversationId: string, jobId: string, actor: string): Promise<AgentJob> {
        await this.owned(conversationId, actor);
        const job = await this.jobs.getJobOrThrow(jobId);
        if (job.originConversationId !== conversationId || !isAssistantSubAgent(job)) throw new NotFoundException('Agent not found in this conversation');
        return job;
    }

    async list(conversationId: string, actor: string): Promise<AssistantAgentView[]> {
        await this.owned(conversationId, actor);
        const agents = await this.conversations.assistantAgents(conversationId);
        return await Promise.all(agents.map((job) => this.view(job)));
    }

    /**
     * Start an investigator task job inside the conversation. The project or repository comes from the conversation's scope, the
     * person's explicit choice, or the same loose-name resolution the tools use. The idempotency key is per conversation and
     * instruction, so a repeated call returns the job that already exists.
     */
    async start(conversationId: string, actor: string, input: { instruction: string; title?: string; project?: string; repository?: string }): Promise<AssistantAgentView> {
        const conversation = await this.owned(conversationId, actor);
        const instruction = input.instruction.trim();
        if (!instruction) throw new BadRequestException('Say what the agent must find out');
        const key = createHash('sha256').update(`assistant-agent\n${conversationId}\n${instruction}`).digest('hex').slice(0, 48);
        const existing = await this.jobsRepository.findByIdempotencyKey(key);
        if (existing) return await this.view(existing);

        const work = await this.resolveWork(conversation.scope, input.project, input.repository);
        const title = (input.title?.trim() || `Investigate: ${instruction}`).slice(0, 160);
        const { job } = await this.reviews.request({ ...work, target: { type: 'task' }, mode: 'investigate', instruction: subAgentPrompt(instruction) }, actor);
        // Never take over a job that another conversation already owns (the request service dedupes per minute, not per chat).
        if (job.originConversationId && job.originConversationId !== conversationId) throw new ConflictException('An identical request is already running from another conversation');

        let marked: AgentJob;
        try {
            marked =
                (await this.jobsRepository.patch(job.id, {
                    idempotencyKey: key,
                    originConversationId: conversationId,
                    issueTitle: title,
                    target: { ...(job.target ?? {}), [ASSISTANT_SUB_AGENT]: true },
                })) ?? job;
        } catch {
            const canonical = await this.jobsRepository.findByIdempotencyKey(key);
            if (canonical && canonical.id !== job.id) {
                await this.jobs.cancel(job.id, 'duplicate sub-agent request', actor).catch(() => undefined);
                return await this.view(canonical);
            }
            throw new ConflictException('The agent could not be started');
        }
        return await this.view(marked);
    }

    /** Another instruction for a running agent of this conversation. The person may write to their own agent. */
    async message(conversationId: string, jobId: string, text: string, actor: string): Promise<AssistantAgentView> {
        const job = await this.agent(conversationId, jobId, actor);
        if (isTerminal(job.state)) throw new ConflictException('This agent has finished; start a new one for new work');
        const body = text.trim();
        if (!body) throw new BadRequestException('Write what the agent should do next');
        await this.control.steer(job.id, body, 'note', actor);
        return await this.view(job);
    }

    /** The answer to the question an agent is blocked on. Only an agent waiting for input can be answered. */
    async answer(conversationId: string, jobId: string, answer: string, actor: string): Promise<AssistantAgentView> {
        const job = await this.agent(conversationId, jobId, actor);
        if (job.state !== 'WAITING_FOR_INPUT') throw new ConflictException(`This agent is not waiting for an answer (${job.state})`);
        const body = answer.trim();
        if (!body) throw new BadRequestException('Answer the question');
        const { job: updated } = await this.jobs.answer(job.id, body, actor);
        return await this.view(updated);
    }

    /** Stops an agent of this conversation; cancelling an already finished one changes nothing. */
    async stop(conversationId: string, jobId: string, reason: string | undefined, actor: string): Promise<boolean> {
        const job = await this.agent(conversationId, jobId, actor);
        await this.jobs.cancel(job.id, reason?.trim() || 'stopped from the assistant chat', actor);
        return true;
    }

    /** The events behind one sub-agent, so the chat can show its live transcript instead of a card linking elsewhere. */
    async transcript(conversationId: string, agentId: string, actor: string, limit = 300) {
        const job = await this.agent(conversationId, agentId, actor);
        return await this.jobs.getEvents(job.id, 0, limit, true);
    }

    /** The project or repository the agent works in: the conversation's scope, or a loose name resolved like find_projects does. */
    private async resolveWork(scope: string | null, projectInput?: string, repositoryInput?: string): Promise<{ platform?: string; scope?: string; repository?: string }> {
        const project = projectInput?.trim();
        const repository = repositoryInput?.trim();
        if (!project && !repository) {
            if (!scope) throw new BadRequestException('Which project? Ask the person, or start the conversation about one');
            const { platform, project: id } = splitScopeRef(scope);
            return { ...(platform ? { platform } : {}), scope: id };
        }
        const all = await this.candidates();
        const pool = project ? all : all.filter((candidate) => candidate.repository);
        const resolved = resolveProject(pool, (project ?? repository)!);
        if (resolved.kind === 'none') {
            // An exact owner/name still works when no host could be listed (the request service resolves the code platform).
            if (repository && /^[\w.-]+\/[\w.-]+$/.test(repository)) return { repository };
            throw new BadRequestException(`No project or repository matches "${project ?? repository}"`);
        }
        if (resolved.kind === 'many') throw new BadRequestException(`"${project ?? repository}" could mean several: ${resolved.candidates.map((candidate) => `${candidate.platform}:${candidate.id}`).join(', ')}`);
        const candidate = resolved.candidate;
        if (candidate.scope && project) return { platform: candidate.platform, scope: candidate.id };
        return { repository: `${candidate.platform}:${candidate.id}` };
    }

    /** Every project and repository the platform can see; one platform being down hides only its own. */
    private async candidates(): Promise<ProjectCandidate[]> {
        const parts: ProjectCandidate[] = [];
        for (const { plugin, ctx } of await this.registry.enabledWith('work-source')) {
            try {
                for (const scope of await plugin.workSource!.listScopes(ctx)) parts.push({ platform: plugin.manifest.id, id: scope.id, label: scope.label || scope.id, scope: true, repository: scope.kind === 'repository' });
            } catch {
                // Down or not configured: skip it.
            }
        }
        for (const { plugin, ctx } of await this.registry.enabledWith('code-host')) {
            try {
                for (const repository of await plugin.codeHost!.listRepositories(ctx)) parts.push({ platform: plugin.manifest.id, id: repository.fullName, label: repository.fullName, scope: false, repository: true });
            } catch {
                // Same.
            }
        }
        return mergeCandidates(parts);
    }

    private async view(job: AgentJob): Promise<AssistantAgentView> {
        const events = await this.jobs.getEvents(job.id, 0, 100, true).catch(() => []);
        const visible = events.filter((event) => !isTelemetry(event.type));
        const last = visible.at(-1) ?? null;
        return {
            id: job.id,
            title: job.issueTitle ?? `Investigate: ${job.repositoryFullName}`,
            state: job.state,
            role: job.role,
            repository: job.repositoryFullName || null,
            project: job.sourceScope ?? job.repositoryFullName ?? null,
            createdAt: iso(job.createdAt),
            updatedAt: iso(job.updatedAt),
            lastActivity: last ? { type: last.type, message: last.message?.slice(0, 500) ?? null, at: last.createdAt } : null,
            question: job.state === 'WAITING_FOR_INPUT' ? pendingQuestion(events) : null,
            summary: summaryOf(job),
            usage: usageFromEvents(events),
        };
    }
}
