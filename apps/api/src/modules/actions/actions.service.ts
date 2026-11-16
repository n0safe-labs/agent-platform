import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { ActionId, ActionResult, ActionView, ProjectHealth } from '@agent-platform/api-contracts/modules/actions';
import type { AgentJob, AgentPlaybookRow } from '@/config/drizzle/schema';
import type { ReviewRequest } from '@/modules/agent-jobs/services/reviews.service';
import { ReviewsService } from '@/modules/agent-jobs/services/reviews.service';
import { AgentJobsService } from '@/modules/agent-jobs/services/agent-jobs.service';
import { CapabilitiesService } from '@/modules/agent-jobs/services/capabilities.service';
import { SharedMemoryService, projectScope, repositoryScope } from '@/modules/agent-jobs/services/shared-memory.service';
import { BindingService } from '@/modules/agent-jobs/services/binding.service';
import { KnowledgeService } from '@/modules/knowledge/knowledge.service';
import type { KnowledgeFreshnessView } from '@/modules/knowledge/repo-freshness.service';
import { RepoFreshnessService } from '@/modules/knowledge/repo-freshness.service';
import { PlaybooksService } from '@/modules/playbooks/playbooks.service';
import { buildPlaybookRequest } from '@/modules/playbooks/utils/playbook-request';
import { JobActionsService } from '@/modules/job-actions/job-actions.service';
import { SchedulesService } from '@/modules/schedules/schedules.service';
import { MONTHLY_CRON, planRefresh, profileTitle, pullRequestNumber, sameMonthlySchedule, summariseJobs } from './utils/actions.logic';

const ACTIONS: ReadonlyArray<Omit<ActionView, 'availability' | 'why'>> = [
    {
        id: 'onboard_project',
        label: 'Onboard project',
        description: 'Learn the repository once, write its profile and memories, and create a paused monthly refresh schedule in one step.',
        requiresApproval: true,
    },
    {
        id: 'learn_repository',
        label: 'Learn repository',
        description: 'Read the repository once and write its profile and repository memories into project knowledge.',
        requiresApproval: true,
    },
    {
        id: 'refresh_knowledge',
        label: 'Refresh knowledge',
        description: 'Re-read the repository, compare it with the stored profile, and append only what changed.',
        requiresApproval: true,
    },
    {
        id: 'security_review',
        label: 'Security review',
        description: 'Audit the repository for vulnerabilities, unsafe patterns and leaked secrets. Read-only.',
        requiresApproval: false,
    },
    {
        id: 'run_tests',
        label: 'Run tests',
        description: 'Run the test suite in the repository and report what passes, fails or could not run. Read-only.',
        requiresApproval: false,
    },
    {
        id: 'triage_issues',
        label: 'Triage issues',
        description: 'Read the open issues and rank them: duplicates, missing information, priority and next step. Read-only.',
        requiresApproval: false,
    },
    {
        id: 'investigate_failure',
        label: 'Investigate failure',
        description: 'Start an investigator for a failed job, with that job’s events and logs as evidence.',
        requiresApproval: false,
    },
    {
        id: 'retry_failed_jobs',
        label: 'Retry failed jobs',
        description: 'Retry the most recent failed jobs of the repository as new runs.',
        requiresApproval: true,
    },
    {
        id: 'review_pull_request',
        label: 'Review pull request',
        description: 'Review one pull request of this repository and report findings. Read-only.',
        requiresApproval: false,
    },
];

interface ScopeContext {
    project: string;
    platform: string;
    scope: string;
    repository: string | null;
    codePlugin: string | null;
    /** Why the project has no usable code repository; null when it has one. */
    repositoryProblem: string | null;
    job: AgentJob | null;
}

const bareRepository = (value: string): string => {
    const trimmed = value.trim();
    const colon = trimmed.indexOf(':');
    return colon > 0 ? trimmed.slice(colon + 1) : trimmed;
};

const projectOf = (job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): string => `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

type ScheduleView = Awaited<ReturnType<SchedulesService['list']>>[number];

/** What a project can do right now, and the same actions scope-locked for an agent job. */
@Injectable()
export class ActionsService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly knowledge: KnowledgeService,
        private readonly playbooks: PlaybooksService,
        private readonly reviews: ReviewsService,
        private readonly memories: SharedMemoryService,
        private readonly capabilities: CapabilitiesService,
        private readonly jobActions: JobActionsService,
        private readonly moduleRef: ModuleRef,
        private readonly freshness: RepoFreshnessService,
    ) {}

    private async binding(): Promise<BindingService> {
        return this.moduleRef.get(BindingService, { strict: false });
    }

    private async schedules(): Promise<SchedulesService> {
        return this.moduleRef.get(SchedulesService, { strict: false });
    }

    private async contextOf(input: { project?: string; repository?: string; job?: string }): Promise<ScopeContext> {
        const job = input.job ? await this.jobs.getJobOrThrow(input.job) : null;
        const rawProject = input.project?.trim() || (job ? projectOf(job) : '');
        const separator = rawProject.indexOf(':');
        if (separator <= 0 || separator === rawProject.length - 1) throw new BadRequestException('project must be written <platform>:<scope>');
        const platform = rawProject.slice(0, separator);
        const scope = rawProject.slice(separator + 1);
        const project = `${platform}:${scope}`;
        const wanted = input.repository?.trim() ? bareRepository(input.repository) : '';

        if (job) {
            const jobProject = projectOf(job);
            if (project !== jobProject) throw new ForbiddenException(`Job ${job.id} belongs to ${jobProject}, not ${project}`);
            if (wanted && wanted.toLowerCase() !== job.repositoryFullName.toLowerCase()) throw new ForbiddenException(`${wanted} is outside job ${job.id}'s repository (${job.repositoryFullName})`);
            return { project, platform, scope, repository: job.repositoryFullName, codePlugin: job.codePlugin, repositoryProblem: null, job };
        }

        const resolved = await (await this.binding()).resolve(platform, scope);
        if (!resolved.ok) {
            return { project, platform, scope, repository: wanted || null, codePlugin: null, repositoryProblem: resolved.reason, job: null };
        }
        const repository = resolved.target.repository;
        if (wanted && wanted.toLowerCase() !== repository.toLowerCase()) throw new ForbiddenException(`${wanted} is outside this project: its code repository is ${repository}`);
        return { project, platform, scope, repository, codePlugin: resolved.target.codePlugin, repositoryProblem: null, job: null };
    }

    private async failedJobs(ctx: ScopeContext): Promise<AgentJob[]> {
        if (!ctx.repository) return [];
        const { jobs } = await this.jobs.list({ repositoryFullName: ctx.repository, state: 'FAILED', limit: 20 });
        return jobs.filter((job) => projectOf(job) === ctx.project);
    }

    private async playbook(ctx: ScopeContext, slug: string): Promise<{ playbook: AgentPlaybookRow } | { why: string }> {
        const playbook = await this.playbooks.getBySlug(slug);
        if (!playbook) return { why: `The “${slug}” playbook is not installed` };
        if (!playbook.enabled) return { why: `The “${playbook.name}” playbook is turned off` };
        if (playbook.scope !== 'global' && playbook.scope !== ctx.project) return { why: `The “${playbook.name}” playbook belongs to another project` };
        return { playbook };
    }

    private async whyFor(id: ActionId, ctx: ScopeContext, failed: readonly AgentJob[], variables?: Record<string, string>): Promise<string | null> {
        if (id === 'investigate_failure') {
            if (!ctx.job) return 'Choose a failed job first';
            return ctx.job.state === 'FAILED' ? null : `Job ${ctx.job.id.slice(0, 8)} is ${ctx.job.state.toLowerCase()}, not failed`;
        }
        if (id === 'retry_failed_jobs') {
            if (!ctx.repository) return ctx.repositoryProblem ?? 'This project has no code repository to work in';
            return failed.length ? null : 'No failed job to retry';
        }
        if (id === 'review_pull_request') {
            if (!ctx.repository) return ctx.repositoryProblem ?? 'This project has no code repository to work in';
            const wanted = text(variables?.pullRequest, 1000) || ctx.job?.pullRequestUrl || null;
            const parsed = pullRequestNumber(wanted, ctx.repository);
            return 'error' in parsed ? 'Choose a pull request first (variables.pullRequest)' : null;
        }
        if (!ctx.repository) return ctx.repositoryProblem ?? 'This project has no code repository to work in';
        if (id === 'onboard_project' || id === 'learn_repository' || id === 'refresh_knowledge') {
            const selected = await this.playbook(ctx, 'onboard-repository');
            return 'why' in selected ? selected.why : null;
        }
        if (id === 'security_review') {
            const selected = await this.playbook(ctx, 'security-review-repository');
            return 'why' in selected ? selected.why : null;
        }
        return null;
    }

    async list(input: { project?: string; repository?: string; job?: string }): Promise<{ project: string; repository: string | null; actions: ActionView[]; knowledgeFreshness: KnowledgeFreshnessView | null }> {
        const ctx = await this.contextOf(input);
        const [failed, knowledgeFreshness] = await Promise.all([
            this.failedJobs(ctx),
            ctx.repository ? this.freshness.freshness({ project: ctx.project, repository: ctx.repository, codePlugin: ctx.codePlugin }) : Promise.resolve(null),
        ]);
        const actions = await Promise.all(
            ACTIONS.map(async (action): Promise<ActionView> => {
                const why = await this.whyFor(action.id, ctx, failed);
                return { ...action, availability: why ? 'unavailable' : 'available', why };
            }),
        );
        // A stale profile is offered as its own action so an agent scanning actions_list knows what to run.
        if (knowledgeFreshness?.status === 'stale') {
            const behind = knowledgeFreshness.commitsBehind === null ? 'many commits' : `${knowledgeFreshness.commitsBehind} commit${knowledgeFreshness.commitsBehind === 1 ? '' : 's'}`;
            const why = await this.whyFor('refresh_knowledge', ctx, failed);
            actions.push({
                id: 'knowledge_freshness',
                label: 'Knowledge is stale',
                description: `The repository profile was learned from an older commit (${behind} behind HEAD). Refresh it so later runs use the current code.`,
                requiresApproval: true,
                availability: why ? 'unavailable' : 'available',
                why,
            });
        }
        return { project: ctx.project, repository: ctx.repository, actions, knowledgeFreshness };
    }

    private async playbookVariables(ctx: ScopeContext, variables: Record<string, string> | undefined): Promise<Record<string, string>> {
        const out: Record<string, string> = {};
        for (const [key, value] of Object.entries(variables ?? {}).slice(0, 30)) {
            const clean = text(value, 4000);
            if (clean) out[key] = clean;
        }
        if (ctx.repository) out.repository = ctx.repository;
        return out;
    }

    private async startPlaybook(action: 'learn_repository' | 'security_review', ctx: ScopeContext, slug: string, variables: Record<string, string> | undefined, actor: string): Promise<ActionResult> {
        const selected = await this.playbook(ctx, slug);
        if ('why' in selected) throw new BadRequestException(selected.why);
        const result = await this.playbooks.run({ playbookId: selected.playbook.id, variables: await this.playbookVariables(ctx, variables), actor });
        return { action, jobId: result.jobId, jobIds: [result.jobId], created: result.created };
    }

    private async refresh(ctx: ScopeContext, variables: Record<string, string> | undefined, actor: string): Promise<ActionResult> {
        const selected = await this.playbook(ctx, 'onboard-repository');
        if ('why' in selected) throw new BadRequestException(selected.why);
        if (!ctx.repository || !ctx.codePlugin) throw new BadRequestException(ctx.repositoryProblem ?? 'This project has no code repository to work in');
        const playbook = selected.playbook;
        const title = profileTitle(ctx.repository);
        const source = await this.knowledge.ensureProjectNotes(ctx.project);
        const page = await this.knowledge.findPage(source, title);
        const memoryRows = await this.memories.list(repositoryScope({ codePlugin: ctx.codePlugin, repositoryFullName: ctx.repository }));
        const plan = planRefresh({ repository: ctx.repository, page: page ? { title: page.title, body: page.body } : null, memories: memoryRows });
        for (const id of plan.removeIds) await this.memories.remove(id).catch(() => false);

        const values = await this.playbookVariables(ctx, variables);
        const rendered = await this.playbooks.render(playbook.id, values);
        if (rendered.missing.length) throw new BadRequestException(`Missing: ${rendered.missing.join(', ')}`);
        const built = buildPlaybookRequest(playbook, values, `${rendered.instruction}\n\n${plan.addendum}`);
        if ('error' in built) throw new BadRequestException(built.error);
        const result = await this.reviews.request(built.request as ReviewRequest, actor);
        return { action: 'refresh_knowledge', jobId: result.job.id, jobIds: [result.job.id], created: result.created };
    }

    /** One step that turns a repository into durable knowledge and keeps it fresh: learn now, schedule a paused monthly refresh. */
    private async onboard(ctx: ScopeContext, variables: Record<string, string> | undefined, actor: string): Promise<ActionResult> {
        const selected = await this.playbook(ctx, 'onboard-repository');
        if ('why' in selected) throw new BadRequestException(selected.why);
        if (!ctx.repository || !ctx.codePlugin) throw new BadRequestException(ctx.repositoryProblem ?? 'This project has no code repository to work in');
        const result = await this.playbooks.run({ playbookId: selected.playbook.id, variables: await this.playbookVariables(ctx, variables), actor });
        const schedule = await this.ensureMonthly(ctx, selected.playbook, actor);
        return {
            action: 'onboard_project',
            jobId: result.jobId,
            jobIds: [result.jobId],
            created: Boolean(result.created) || schedule.created,
            plan: [
                `Read ${ctx.repository} once and write “${profileTitle(ctx.repository)}” into Project notes.`,
                `Save repository-scoped memories (commands, conventions, pitfalls) for ${repositoryScope({ codePlugin: ctx.codePlugin, repositoryFullName: ctx.repository })}.`,
                `Run the same onboarding again every month (${MONTHLY_CRON}, UTC), paused until someone turns it on.`,
            ],
            links: { job: `/jobs/${result.jobId}`, schedule: '/schedules' },
            schedule: schedule.schedule,
        };
    }

    async run(input: { action: ActionId; project?: string; repository?: string; job?: string; variables?: Record<string, string> }, actor: string): Promise<ActionResult> {
        const ctx = await this.contextOf(input);
        // `knowledge_freshness` only appears in the list while stale; it is the same refresh under a name an agent can act on.
        const action = ACTIONS.find((entry) => entry.id === input.action) ?? (input.action === 'knowledge_freshness' ? { id: input.action, label: 'Knowledge is stale', description: '', requiresApproval: true } : null);
        if (!action) throw new BadRequestException('Unknown action');
        const variables = input.variables ?? {};
        const why = await this.whyFor(input.action, ctx, await this.failedJobs(ctx), variables);
        if (why) throw new BadRequestException(`${action.label}: ${why}`);

        if (['learn_repository', 'onboard_project', 'refresh_knowledge', 'knowledge_freshness'].includes(input.action) && ctx.repository) {
            // Capture the revision before the job reads the repository: that is what the profile will describe.
            await this.freshness.recordLearned({ project: ctx.project, repository: ctx.repository, codePlugin: ctx.codePlugin });
        }

        switch (input.action) {
            case 'onboard_project':
                return await this.onboard(ctx, variables, actor);
            case 'learn_repository':
                return await this.startPlaybook('learn_repository', ctx, 'onboard-repository', variables, actor);
            case 'refresh_knowledge':
            case 'knowledge_freshness':
                return await this.refresh(ctx, variables, actor);
            case 'security_review':
                return await this.startPlaybook('security_review', ctx, 'security-review-repository', variables, actor);
            case 'run_tests': {
                const focus = text(variables.focus ?? variables.scope, 1000);
                const instruction = [
                    `Run the test suite of ${ctx.repository}. Do not change files, commit or fix anything.`,
                    focus ? `Narrow it to: ${focus}` : 'Run all the tests the repository documents, then the exact command for one test.',
                    'Report each suite as passed, failed or could not run, with the failing test names and the relevant output. If the tests cannot run here, say exactly what stopped you.',
                ].join('\n\n');
                const result = await this.reviews.request({ repository: ctx.repository ?? undefined, target: { type: 'repository', paths: [] }, mode: 'test', instruction }, actor);
                return { action: 'run_tests', jobId: result.job.id, jobIds: [result.job.id], created: result.created };
            }
            case 'triage_issues': {
                const focus = text(variables.focus, 1000);
                const instruction = [
                    `Triage the open issues of ${ctx.repository}. Read the issues and the code they touch; change nothing.`,
                    focus ? `Focus on: ${focus}` : 'Group duplicates, flag missing reproduction or context, rank by impact and effort, and propose the next step for each issue worth doing.',
                    'Give a short list, most important first, with issue numbers and evidence.',
                ].join('\n\n');
                const result = await this.reviews.request({ repository: ctx.repository ?? undefined, target: { type: 'repository', paths: [] }, mode: 'investigate', instruction }, actor);
                return { action: 'triage_issues', jobId: result.job.id, jobIds: [result.job.id], created: result.created };
            }
            case 'investigate_failure': {
                if (!ctx.job) throw new BadRequestException('Choose a failed job first');
                const result = await this.jobActions.investigateFailure(ctx.job.id, actor);
                return { action: 'investigate_failure', jobId: result.jobId, jobIds: [result.jobId], created: result.created };
            }
            case 'retry_failed_jobs': {
                const failed = (await this.failedJobs(ctx)).slice(0, 5);
                const outcomes = await Promise.allSettled(failed.map((job) => this.jobs.retry(job.id, actor)));
                const started = outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value] : []));
                const jobIds = started.map((entry) => entry.job.id);
                if (!jobIds.length) {
                    const first = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
                    throw new BadRequestException(first ? String(first.reason) : 'No failed job could be retried');
                }
                return { action: 'retry_failed_jobs', jobId: jobIds[0] ?? null, jobIds, created: started.some((entry) => entry.created) };
            }
            case 'review_pull_request': {
                const parsed = pullRequestNumber(text(variables.pullRequest, 1000) || ctx.job?.pullRequestUrl, ctx.repository ?? '');
                if ('error' in parsed) throw new BadRequestException(parsed.error);
                const instruction = [
                    `Review pull request #${parsed.number} in ${ctx.repository}. Read the whole diff and the code around each change; change nothing.`,
                    'Report findings with file:line and evidence, most serious first. Say what you checked and what you could not check.',
                ].join('\n\n');
                const result = await this.reviews.request({ repository: ctx.repository ?? undefined, target: { type: 'pull_request', number: parsed.number }, mode: 'review', instruction }, actor);
                return { action: 'review_pull_request', jobId: result.job.id, jobIds: [result.job.id], created: result.created };
            }
            default:
                throw new BadRequestException('Unknown action');
        }
    }

    async health(projectInput: string): Promise<ProjectHealth> {
        const ctx = await this.contextOf({ project: projectInput });
        const schedules = await this.schedules();
        const [jobResult, notes, scheduleRows, projectMemories, repoMemories, knowledgeFreshness] = await Promise.all([
            ctx.repository ? this.jobs.list({ repositoryFullName: ctx.repository, limit: 500 }) : Promise.resolve({ jobs: [] as AgentJob[], total: 0 }),
            this.knowledge.notesOverview({ scope: ctx.project, limit: 1, offset: 0 }).catch(() => null),
            schedules.list().catch(() => [] as ScheduleView[]),
            this.memories.list(projectScope({ sourcePlugin: ctx.platform, sourceScope: ctx.scope, repositoryFullName: ctx.repository ?? ctx.scope })).catch(() => []),
            ctx.repository && ctx.codePlugin ? this.memories.list(repositoryScope({ codePlugin: ctx.codePlugin, repositoryFullName: ctx.repository })).catch(() => []) : Promise.resolve([]),
            ctx.repository ? this.freshness.freshness({ project: ctx.project, repository: ctx.repository, codePlugin: ctx.codePlugin }).catch(() => null) : Promise.resolve(null),
        ]);
        const jobs = jobResult.jobs.filter((job) => projectOf(job) === ctx.project);
        const summary = summariseJobs(jobs, new Date());
        const pending = await this.capabilities.pendingJobIds(jobs.map((job) => job.id)).catch(() => new Set<string>());
        const now = Date.now();
        const overdue = scheduleRows.filter((schedule) => schedule.enabled && schedule.nextRunAt && Date.parse(schedule.nextRunAt) < now && (schedule.scope === ctx.project || (ctx.repository && schedule.repository === ctx.repository))).length;
        return {
            project: ctx.project,
            repository: ctx.repository,
            checkedAt: new Date().toISOString(),
            lastJob: summary.lastJob ? { id: summary.lastJob.id, state: summary.lastJob.state, title: summary.lastJob.title ?? null, at: new Date(summary.lastJob.createdAt).toISOString() } : null,
            successRate30d: summary.successRate30d,
            jobs30d: summary.jobs30d,
            activeJobs: summary.activeJobs,
            pendingApprovals: pending.size,
            overdueSchedules: overdue,
            notesPages: notes?.total ?? 0,
            memories: { project: projectMemories.length, repository: repoMemories.length, total: projectMemories.length + repoMemories.length },
            knowledgeFreshness,
        };
    }

    private async ensureMonthly(ctx: ScopeContext, playbook: AgentPlaybookRow, actor: string): Promise<{ schedule: ScheduleView; created: boolean }> {
        const schedules = await this.schedules();
        const existing = (await schedules.list()).find((row) => sameMonthlySchedule(row, { playbookId: playbook.id, scope: ctx.project, repository: ctx.repository! }));
        if (existing) return { schedule: existing, created: false };
        const schedule = await schedules.create(
            {
                name: `Monthly knowledge refresh · ${ctx.repository}`.slice(0, 120),
                scope: ctx.project,
                repository: ctx.repository!,
                cron: MONTHLY_CRON,
                timezone: 'UTC',
                mode: 'investigate',
                target: { type: 'repository', paths: [] },
                instruction: null,
                environment: null,
                playbookId: playbook.id,
                variables: { repository: ctx.repository! },
                enabled: false,
                overlap: 'skip',
            },
            actor,
        );
        return { schedule, created: true };
    }

    async monthlySchedule(input: { project: string; repository?: string }, actor: string): Promise<{ schedule: ScheduleView; created: boolean }> {
        const ctx = await this.contextOf(input);
        if (!ctx.repository) throw new BadRequestException(ctx.repositoryProblem ?? 'This project has no code repository to work in');
        const selected = await this.playbook(ctx, 'onboard-repository');
        if ('why' in selected) throw new BadRequestException(selected.why);
        return await this.ensureMonthly(ctx, selected.playbook, actor);
    }
}
