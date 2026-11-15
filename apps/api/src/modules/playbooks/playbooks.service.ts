import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import type { PlaybookInput } from '@agent-platform/api-contracts';
import { actorLabel } from '@/core/auth/principal';
import type { AgentPlaybookRow, NewAgentPlaybookRow, PlaybookVariableDef } from '@/config/drizzle/schema';
import { ReviewsService, type ReviewRequest } from '@/modules/agent-jobs/services/reviews.service';
import { PlaybooksRepository } from './playbooks.repository';
import { buildPlaybookRequest, effectiveValues, valueProblems } from './utils/playbook-request';
import { planSeed } from './utils/playbook-seed';
import { playbookError, slugify, uniqueSlug } from './utils/playbook-validate';
import { renderTemplate } from './utils/playbook-template';

const normalise = (variables: PlaybookInput['variables']): PlaybookVariableDef[] =>
    variables.map((variable) => ({
        key: variable.key,
        label: variable.label,
        type: variable.type,
        required: variable.required ?? false,
        default: variable.default?.trim() ? variable.default : null,
        options: variable.type === 'select' ? variable.options ?? [] : [],
        help: variable.help ?? '',
    }));

/**
 * Playbooks: reusable, parameterised task templates. A run fills the template, works out the target and the place to work in from the
 * variables, and starts an ordinary review/test/investigation job through `ReviewsService`, so every policy applies as usual.
 */
@Injectable()
export class PlaybooksService implements OnApplicationBootstrap {
    private readonly logger = new Logger(PlaybooksService.name);

    constructor(
        private readonly repository: PlaybooksRepository,
        private readonly reviews: ReviewsService,
    ) {}

    async onApplicationBootstrap(): Promise<void> {
        try {
            await this.seed();
        } catch (error) {
            this.logger.warn(`Could not seed the built-in playbooks: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** Inserts missing built-ins and refreshes outdated ones; safe to run any number of times. */
    async seed(): Promise<{ inserted: number; updated: number }> {
        const actions = planSeed(await this.repository.list());
        for (const action of actions) {
            if (action.kind === 'insert') await this.repository.insert(action.values);
            else await this.repository.updateBySlug(action.slug, action.values);
        }
        return { inserted: actions.filter((action) => action.kind === 'insert').length, updated: actions.filter((action) => action.kind === 'update').length };
    }

    /** Global playbooks, plus the ones of one project when `scope` is given. */
    async list(scope?: string): Promise<AgentPlaybookRow[]> {
        return await this.repository.list(scope && scope !== 'global' ? ['global', scope] : ['global']);
    }

    async all(): Promise<AgentPlaybookRow[]> {
        return await this.repository.list();
    }

    async get(id: string): Promise<AgentPlaybookRow> {
        const row = await this.repository.find(id);
        if (!row) throw new NotFoundException('That playbook does not exist');
        return row;
    }

    async getBySlug(slug: string): Promise<AgentPlaybookRow | null> {
        return await this.repository.findBySlug(slug.trim().toLowerCase());
    }

    private async freeSlug(wanted: string): Promise<string> {
        const taken = new Set((await this.repository.list()).map((row) => row.slug));
        return uniqueSlug(wanted, taken);
    }

    async create(input: PlaybookInput, actor = actorLabel()): Promise<AgentPlaybookRow> {
        const variables = normalise(input.variables);
        const problem = playbookError({ name: input.name, mode: input.mode, instruction: input.instruction, variables, targetVariable: input.targetVariable, environmentVariable: input.environmentVariable });
        if (problem) throw new BadRequestException(problem);
        if (input.slug && (await this.repository.findBySlug(input.slug))) throw new ConflictException(`There is already a playbook called “${input.slug}”`);
        return await this.repository.insert({
            slug: input.slug ?? (await this.freeSlug(slugify(input.name))),
            name: input.name,
            description: input.description,
            category: input.category,
            icon: input.icon,
            mode: input.mode,
            instruction: input.instruction,
            variables,
            targetVariable: input.targetVariable,
            environmentVariable: input.environmentVariable,
            scope: input.scope,
            builtin: false,
            enabled: input.enabled,
            version: 0,
            createdBy: actor,
        });
    }

    async update(id: string, patch: Partial<PlaybookInput>): Promise<AgentPlaybookRow> {
        const current = await this.get(id);
        if (current.builtin) {
            const keys = Object.keys(patch).filter((key) => (patch as Record<string, unknown>)[key] !== undefined);
            if (keys.some((key) => key !== 'enabled')) throw new BadRequestException('A built-in playbook cannot be edited: duplicate it to customise it');
            return (await this.repository.update(id, { enabled: patch.enabled ?? current.enabled }))!;
        }
        const variables = patch.variables ? normalise(patch.variables) : current.variables;
        const merged = {
            name: patch.name ?? current.name,
            mode: patch.mode ?? current.mode,
            instruction: patch.instruction ?? current.instruction,
            variables,
            targetVariable: patch.targetVariable !== undefined ? patch.targetVariable : current.targetVariable,
            environmentVariable: patch.environmentVariable !== undefined ? patch.environmentVariable : current.environmentVariable,
        };
        const problem = playbookError(merged);
        if (problem) throw new BadRequestException(problem);
        if (patch.slug && patch.slug !== current.slug && (await this.repository.findBySlug(patch.slug))) throw new ConflictException(`There is already a playbook called “${patch.slug}”`);
        const values: Partial<NewAgentPlaybookRow> = { ...merged };
        for (const key of ['slug', 'description', 'category', 'icon', 'scope', 'enabled'] as const) if (patch[key] !== undefined) (values as Record<string, unknown>)[key] = patch[key];
        return (await this.repository.update(id, values))!;
    }

    async remove(id: string): Promise<void> {
        const current = await this.get(id);
        if (current.builtin) throw new BadRequestException('A built-in playbook cannot be deleted: turn it off instead');
        await this.repository.remove(id);
    }

    /** A copy anyone can edit, also of a built-in one. */
    async duplicate(id: string, actor = actorLabel()): Promise<AgentPlaybookRow> {
        const source = await this.get(id);
        return await this.repository.insert({
            slug: await this.freeSlug(`${source.slug.slice(0, 50)}-copy`),
            name: `${source.name} (copy)`.slice(0, 100),
            description: source.description,
            category: source.category,
            icon: source.icon,
            mode: source.mode,
            instruction: source.instruction,
            variables: source.variables,
            targetVariable: source.targetVariable,
            environmentVariable: source.environmentVariable,
            scope: source.scope,
            builtin: false,
            enabled: true,
            version: 0,
            createdBy: actor,
        });
    }

    /** What the agent would be told with these values, and the required variables that have none. */
    async render(playbookId: string, variables: Record<string, string>): Promise<{ instruction: string; missing: string[] }> {
        const playbook = await this.get(playbookId);
        const values = effectiveValues(playbook.variables, variables);
        const { text, missing } = renderTemplate(playbook.instruction, playbook.variables, values);
        return { instruction: text, missing };
    }

    /** Starts the playbook as a job: the same path as the Reviews page. */
    async run(input: { playbookId: string; variables: Record<string, string>; actor: string }): Promise<{ jobId: string; created: boolean }> {
        const playbook = await this.get(input.playbookId);
        if (!playbook.enabled) throw new BadRequestException(`“${playbook.name}” is turned off`);
        const values = effectiveValues(playbook.variables, input.variables ?? {});
        const rendered = renderTemplate(playbook.instruction, playbook.variables, values);
        if (rendered.missing.length) {
            const labels = rendered.missing.map((key) => playbook.variables.find((variable) => variable.key === key)?.label ?? key);
            throw new BadRequestException(`Missing: ${labels.join(', ')}`);
        }
        const problem = valueProblems(playbook.variables, values);
        if (problem) throw new BadRequestException(problem);
        const built = buildPlaybookRequest(playbook, values, rendered.text);
        if ('error' in built) throw new BadRequestException(built.error);
        const { job, created } = await this.reviews.request(built.request as ReviewRequest, input.actor);
        return { jobId: job.id, created };
    }
}
