import { Injectable, NotFoundException } from '@nestjs/common';
import type { PromptPreview, PromptSection, PromptSectionToggles, PromptTool } from '@agent-platform/api-contracts';
import { redactSecrets } from '@/core/agent-runtime/utils/redaction';
import { buildAgentPrompt, type PromptContext } from '@/modules/agent-jobs/services/agent-prompt.service';
import { AgentJobsRepository } from '@/modules/agent-jobs/repositories/agent-jobs.repository';
import { AgentRepositoryConfigsRepository } from '@/modules/agent-jobs/repositories/agent-repository-configs.repository';
import { SharedMemoryService } from '@/modules/agent-jobs/services/shared-memory.service';
import { EnvironmentsService } from '@/modules/agent-jobs/services/environments.service';
import { renderSharedContext } from '@/modules/agent-jobs/utils/shared-context';
import { renderEnvironments } from '@/modules/agent-jobs/utils/environments';
import { autonomyOf } from '@/modules/agent-jobs/utils/scoped-settings';
import { presetTools, toolPresetOf, type ToolPreset } from '@/modules/agent-jobs/utils/tool-presets';
import { AGENT_ROLES, type AgentRole } from '@/modules/agent-jobs/utils/roles';
import { toolCatalogue } from '@/modules/tool-catalog/tool-catalog.service';
import { KnowledgeService } from '@/modules/knowledge/knowledge.service';
import { PromptContextService } from '@/modules/extensions/prompt-context.service';
import {
    applySectionToggles,
    DEFAULT_PROMPT_SECTIONS,
    estimateTokens,
    KNOWLEDGE_TOKEN_BUDGET,
    omittedNote,
    promptWarnings,
    SECTION_LABEL,
    selectWithinBudget,
    splitPromptSections,
} from './prompt-preview.logic';
import { PromptSectionsService } from './prompt-sections.service';

export interface PreviewRequest {
    jobId?: string;
    repositoryFullName?: string;
    role?: AgentRole;
    issueNumber?: number;
    issueTitle?: string;
    issueBody?: string;
    projectInstructions?: string;
    repositoryInstructions?: string;
    scope?: string;
}

const memoryCost = (row: { title: string; body: string }): number => estimateTokens(`${row.title} ${row.body}`) + 8;
const knowledgeCost = (hit: { title: string; snippet: string }): number => estimateTokens(`${hit.title} ${hit.snippet}`) + 6;

/**
 * "What is the agent about to be told?" Assembled from the same config, memories, knowledge and extensions a run uses,
 * with the same prompt builder, so the preview is the prompt and not a second description of it.
 *
 * Secrets never leave here: the text is scrubbed of token-shaped strings and the preview carries no live credential.
 */
@Injectable()
export class PromptPreviewService {
    constructor(
        private readonly jobs: AgentJobsRepository,
        private readonly configs: AgentRepositoryConfigsRepository,
        private readonly memory: SharedMemoryService,
        private readonly knowledge: KnowledgeService,
        private readonly environments: EnvironmentsService,
        private readonly extensions: PromptContextService,
        private readonly sections: PromptSectionsService,
    ) {}

    async forJob(jobId: string): Promise<PromptPreview> {
        const job = await this.jobs.findById(jobId);
        if (!job) throw new NotFoundException('Unknown agent job');
        const scope = `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;
        const config = await this.configs.findByScope(job.sourcePlugin, job.sourceScope ?? job.repositoryFullName);
        const toggles = await this.sections.forScope(scope);
        const query = [job.issueTitle, job.triggerRequest].filter(Boolean).join('\n');
        const memories = toggles.memory ? await this.memory.retrieveRanked(job, query, { limit: 8 }).catch(() => ({ rows: [], omitted: 0, note: '' })) : { rows: [], omitted: 0, note: '' };
        const knowledge = toggles.knowledge ? await this.searchKnowledge(query, this.knowledge.scopesFor(job)) : { hits: [], omitted: 0 };
        const extensionText = toggles.extensions ? await this.extensions.forJob(job).catch(() => []) : [];
        const environmentRows = toggles.environments && job.role === 'qa_tester' ? await this.environments.forJob(job).catch(() => []) : [];
        const context: PromptContext = {
            repositoryFullName: job.repositoryFullName,
            workRef: job.issueNumber > 0 ? `#${job.issueNumber}` : null,
            sourcePlugin: job.sourcePlugin === job.codePlugin ? null : job.sourcePlugin,
            issueNumber: job.issueNumber,
            issueTitle: job.issueTitle,
            baseRef: job.baseRef,
            role: job.role,
            extraInstruction: job.triggerRequest,
            projectInstructions: config?.instructions ?? null,
            effort: effortOf(config?.effort),
            toolPreset: toolPresetOf(config),
            autonomy: autonomyOf(config),
            shared: renderSharedContext({ memories: memories.rows.map((row) => ({ kind: row.kind, title: row.title, body: row.body, scope: row.scope, pinned: row.pinned })) }) || undefined,
            sharing: { comments: true, memory: toggles.memory, coordination: true },
            platformTools: toggles.knowledge,
            extensions: extensionText,
            testing: toggles.environments ? { environments: renderEnvironments(environmentRows) } : null,
        };
        return this.render(context, {
            jobId: job.id,
            scope,
            repository: job.repositoryFullName,
            role: job.role,
            toggles,
            memories: memories.rows,
            memoryOmitted: memories.omitted,
            knowledge: knowledge.hits,
            knowledgeOmitted: knowledge.omitted,
        });
    }

    async preview(input: PreviewRequest): Promise<PromptPreview> {
        if (input.jobId) return await this.forJob(input.jobId);
        const repository = input.repositoryFullName?.trim();
        if (!repository) throw new NotFoundException('Give a jobId or a repositoryFullName');
        const [sourcePlugin, projectScope] = splitScope(input.scope);
        const config = projectScope ? await this.configs.findByScope(sourcePlugin, projectScope) : null;
        const toggles = input.scope ? await this.sections.forScope(input.scope) : { ...DEFAULT_PROMPT_SECTIONS };
        const context: PromptContext = {
            repositoryFullName: repository,
            issueNumber: input.issueNumber ?? 0,
            issueTitle: input.issueTitle ?? null,
            issueBody: input.issueBody ?? null,
            role: roleOf(input.role),
            projectInstructions: input.projectInstructions ?? null,
            instructionsFromRepo: input.repositoryInstructions ?? null,
            effort: effortOf(config?.effort),
            toolPreset: toolPresetOf(config),
            autonomy: config ? autonomyOf(config) : 'interactive',
            platformTools: toggles.knowledge,
            sharing: { comments: true, memory: toggles.memory, coordination: true },
        };
        return this.render(context, {
            jobId: null,
            scope: input.scope ?? `${sourcePlugin}:${projectScope ?? repository}`,
            repository,
            role: roleOf(input.role),
            toggles,
            memories: [],
            memoryOmitted: 0,
            knowledge: [],
            knowledgeOmitted: 0,
        });
    }

    private async searchKnowledge(query: string, scopes: string[]): Promise<{ hits: Array<{ title: string; source: string; url: string | null; score: number; snippet: string }>; omitted: number }> {
        if (!query.trim()) return { hits: [], omitted: 0 };
        const found = await this.knowledge.search({ scopes, query, limit: 10 }).catch(() => []);
        const { kept, omitted } = selectWithinBudget(found, { budgetTokens: KNOWLEDGE_TOKEN_BUDGET, tokensOf: knowledgeCost });
        return { hits: kept.map((hit) => ({ title: hit.title, source: hit.sourceName, url: hit.url, score: hit.score, snippet: hit.snippet })), omitted: omitted.length };
    }

    private render(
        context: PromptContext,
        input: {
            jobId: string | null;
            scope: string;
            repository: string;
            role: string;
            toggles: PromptSectionToggles;
            memories: Array<{ id: string; title: string; scope: string; pinned: boolean; body: string }>;
            memoryOmitted: number;
            knowledge: Array<{ title: string; source: string; url: string | null; score: number; snippet: string }>;
            knowledgeOmitted: number;
        },
    ): PromptPreview {
        const applied = applySectionToggles(context, input.toggles);
        const raw = buildAgentPrompt(applied.context);
        const prompt = redactSecrets(raw);
        const sections = splitPromptSections(prompt);
        // A switched-off section is shown, not silently missing: the reader sees it was a choice.
        const skipped: PromptSection[] = disabledToggles(input.toggles).map((name) => ({
            id: `off-${name}`,
            label: SECTION_LABEL[name],
            included: false,
            reason: 'Switched off for this project',
            chars: 0,
            tokens: 0,
            text: '',
        }));
        const all = [...sections, ...skipped];
        const notes = [
            input.memoryOmitted ? omittedNote(input.memoryOmitted, 'memory') : '',
            input.knowledgeOmitted ? omittedNote(input.knowledgeOmitted, 'knowledge match', 'knowledge matches') : '',
        ].filter(Boolean);
        const shown = notes.length ? `${prompt}\n\n${notes.join('\n')}` : prompt;
        const tokenEstimate = estimateTokens(shown);
        const memoryTokens = input.memories.reduce((sum, row) => sum + memoryCost(row), 0);
        const knowledgeTokens = input.knowledge.reduce((sum, hit) => sum + knowledgeCost(hit), 0);
        const tools = this.tools(input.role, toolPresetOf(context), input.toggles);
        return {
            jobId: input.jobId,
            scope: input.scope,
            repository: input.repository,
            role: input.role,
            prompt: shown,
            sections: all,
            toggles: input.toggles,
            tools,
            memory: input.memories.map((row) => ({ id: row.id, title: row.title, scope: row.scope, pinned: row.pinned, tokens: memoryCost(row) })),
            knowledge: input.knowledge.map((hit) => ({ title: hit.title, source: hit.source, url: hit.url, score: hit.score, snippets: [hit.snippet] })),
            budgets: { memoryTokens, knowledgeTokens, sectionTokens: sections.reduce((sum, section) => sum + section.tokens, 0), totalTokens: tokenEstimate },
            tokenEstimate,
            warnings: promptWarnings(sections, tokenEstimate),
            redacted: prompt !== raw,
        };
    }

    private tools(role: string, preset: ToolPreset, toggles: PromptSectionToggles): PromptTool[] {
        const allowed = presetTools(preset).tools;
        const catalogue = toolCatalogue(roleOf(role));
        const native = catalogue
            .filter((tool) => tool.source === 'native')
            .map((tool) => ({ name: tool.id, source: 'native' as const, access: tool.access, offered: !allowed || allowed.includes(tool.id) }));
        const platform = catalogue
            .filter((tool) => tool.source === 'platform')
            .map((tool) => ({ name: tool.name, source: 'platform' as const, access: tool.access, offered: toggles.knowledge || toggles.extensions }));
        return [...native, ...platform];
    }
}

const roleOf = (value: string | undefined): AgentRole => ((AGENT_ROLES as readonly string[]).includes(value ?? '') ? (value as AgentRole) : 'issue_solver');

const effortOf = (value: string | undefined): 'quick' | 'standard' | 'thorough' | undefined => (value === 'quick' || value === 'standard' || value === 'thorough' ? value : undefined);

const splitScope = (scope: string | undefined): [string, string | null] => {
    const at = scope?.indexOf(':') ?? -1;
    return at > 0 ? [scope!.slice(0, at), scope!.slice(at + 1)] : ['github', scope?.trim() || null];
};

const disabledToggles = (toggles: PromptSectionToggles): Array<keyof PromptSectionToggles> =>
    (Object.keys(DEFAULT_PROMPT_SECTIONS) as Array<keyof PromptSectionToggles>).filter((name) => !toggles[name]);
