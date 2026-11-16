import { BadRequestException, Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { codeHostContract } from '@agent-platform/api-contracts';
import type { PlatformCapability, PlatformHealthReport, PlatformPlugin } from '@agent-platform/plugin-sdk';
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { PluginConfigService } from '@/core/plugins/plugin-config.service';
import { actorLabel } from '@/core/auth/principal';
import { RequireRole } from '@/core/auth/decorators';
import { AuthService } from '@/core/auth/auth.service';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { AgentWebhookDeliveriesRepository } from '../repositories/agent-webhook-deliveries.repository';
import { AgentScopedSettingsRepository } from '../repositories/agent-scoped-settings.repository';
import { AgentJobsService } from '../services/agent-jobs.service';
import { deliverOutboundWebhook, type OutboundDeliveryRecord, type OutboundWebhookConfig } from './outbound-webhook';
import {
    addToMergeQueue,
    bulkTriageOrder,
    conflictJobKey,
    decideConflictResolution,
    deriveLifecycle,
    mergeQueueEntryStatus,
    moveInMergeQueue,
    normalizeMergeQueue,
    prNumberFromUrl,
    removeFromMergeQueue,
    renderConflictPrompt,
    renderTriagePrompt,
    reviewSlaRows,
    triageRevisionKey,
    type MergeQueueChecks,
} from '../utils/ci-followup';
import { parseTriageBlock } from '@/plugins/github/triage-result';
import { SettingsService } from '@/modules/settings/settings.service';

/** How one ticket is mirror-created on another platform; stored by both plugins under the same shape. */
export interface TicketMirrorRecord {
    platform: string;
    scope: string;
    number: number;
    url: string | null;
    ref: string;
    platformName: string;
    targetPlatform: string;
    targetScope: string;
    targetNumber: number;
    targetUrl: string | null;
    targetRef: string;
    targetPlatformName: string;
    createdAt: string;
}

/** One record per item per plugin store: the source and the target both answer `mirrorStatus`. */
export const mirrorStoreKey = (scope: string, number: number): string => `ticket-mirror:${scope}:${number}`;

/** The marker that makes the link comment idempotent across retries. */
export const mirrorCommentMarker = (record: TicketMirrorRecord): string => `<!-- ticket-mirror:${record.targetPlatform}:${record.targetScope}#${record.targetNumber} -->`;

/** The body of the mirrored ticket: the original, then where it came from. */
export function mirrorTicketBody(input: { body: string; ref: string; platformName: string }): string {
    const origin = `Mirrored from **${input.ref}** on ${input.platformName}. Status changes are shown on both tickets.`;
    return input.body.trim() ? `${input.body.trim()}\n\n---\n${origin}` : origin;
}

/**
 * Platforms (GitHub, Jira...) as the dashboard sees them. Every call names a platform plugin (`platform`), or means the
 * primary one; the answer comes from that plugin's own work-source or code-host facet.
 */
@Controller()
export class CodeHostController {
    constructor(
        private readonly registry: PluginRegistry,
        private readonly configs: PluginConfigService,
        private readonly events: PlatformEventsService,
        private readonly auth: AuthService,
        private readonly deliveries: AgentWebhookDeliveriesRepository,
        private readonly jobs: AgentJobsService,
        private readonly settings: SettingsService,
        private readonly scoped: AgentScopedSettingsRepository,
    ) {}

    /** Where the platform must send its webhooks: null when GitHub/Jira could never reach this server. */
    private webhookUrlFor(platform: string): string | null {
        const publicApi = (this.registry.publicApiUrl ?? '').replace(/\/+$/, '');
        return publicApi && isPublicUrl(publicApi) ? `${publicApi}/webhooks/${platform}` : null;
    }

    private async platform(id?: string) {
        return await this.registry.platform(id ?? (await this.registry.defaultPlatformId()));
    }

    /**
     * Platforms are enabled when needed: starting to set one up (registering or connecting its bot) turns it on, since
     * its own redirects and webhooks only work while it is enabled.
     */
    private async platformToSetUp(id: string | undefined) {
        if (!id) throw new BadRequestException('Name the platform to set up');
        const entry = this.registry.get(id);
        if (entry && !(await this.registry.isEnabled(id))) {
            await this.configs.setEnabled(entry.plugin.manifest, true, actorLabel());
            this.events.emit('plugins', id);
        }
        return await this.registry.platform(id);
    }

    private async workSource(id?: string) {
        return await this.registry.workSource(id ?? (await this.registry.defaultPlatformId('work-source')));
    }

    private async codeHost(id?: string) {
        return await this.registry.codeHost(id ?? (await this.registry.defaultPlatformId('code-host')));
    }

    @Implement(codeHostContract.platforms)
    platforms() {
        return implement(codeHostContract.platforms).handler(async () => {
            const out = [];
            for (const { plugin } of this.registry.platforms()) {
                const id = plugin.manifest.id;
                const enabled = await this.registry.isEnabled(id);
                let bot = null;
                let configured = false;
                let warnings: string[] = [];
                if (enabled) {
                    try {
                        const ctx = await this.registry.context(id);
                        const status = await plugin.status(ctx);
                        configured = status.configured;
                        warnings = status.warnings ?? [];
                        bot = status.bot ? { name: status.bot.name, handle: status.bot.handle, avatarUrl: status.bot.avatarUrl } : null;
                    } catch {
                        // An unreachable platform is listed as not configured instead of breaking the whole page.
                    }
                }
                out.push({
                    id,
                    name: plugin.manifest.name,
                    provides: (plugin.manifest.provides ?? []) as PlatformCapability[],
                    enabled,
                    canSignIn: Boolean(plugin.signIn),
                    configured,
                    bot,
                    warnings,
                });
            }
            // Enabled platforms first, then by name.
            out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
            return { platforms: out };
        });
    }

    @Implement(codeHostContract.status)
    status() {
        return implement(codeHostContract.status).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            const status = await plugin.status(ctx);
            return {
                ...status,
                warnings: status.warnings ?? [],
                webhookHint: status.webhookHint ?? null,
                scopes: status.scopes ?? [],
                plugin: { id: plugin.manifest.id, name: plugin.manifest.name },
                provides: (plugin.manifest.provides ?? []) as PlatformCapability[],
                webhookUrl: this.webhookUrlFor(plugin.manifest.id),
                canConnectAccount: Boolean(plugin.speakingAccount),
                canCreateBot: Boolean(plugin.startRegistration),
                canLinkAssignee: Boolean(plugin.setAssignee),
                connect: plugin.connect
                    ? {
                          fields: plugin.connect.fields,
                          instructions: await plugin.connect.instructions(ctx),
                          canLookup: Boolean(plugin.connect.lookup),
                          groups: plugin.connect.groups ?? [],
                          links: plugin.connect.links?.(ctx) ?? [],
                      }
                    : null,
                rotate: plugin.rotate ? { fields: plugin.rotate.fields, instructions: await plugin.rotate.instructions(ctx), links: await plugin.rotate.links(ctx) } : null,
            };
        });
    }

    @Implement(codeHostContract.operations)
    operations() {
        return implement(codeHostContract.operations).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations) return null;
            return await plugin.operations.overview(ctx, input.repositoryFullName);
        });
    }

    @Implement(codeHostContract.operationAction)
    operationAction() {
        return implement(codeHostContract.operationAction).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations) throw new BadRequestException(`${plugin.manifest.name} does not expose operational actions`);
            try {
                if (input.action === 'rerun') {
                    if (!plugin.operations.rerunWorkflow) throw new BadRequestException('Re-running workflow runs is not supported by this platform');
                    await plugin.operations.rerunWorkflow(ctx, input.repositoryFullName, input.runId);
                } else if (input.action === 'rerun_failed') {
                    if (!plugin.operations.rerunFailedWorkflow) throw new BadRequestException('Re-running failed workflow jobs is not supported by this platform');
                    await plugin.operations.rerunFailedWorkflow(ctx, input.repositoryFullName, input.runId);
                } else {
                    if (!plugin.operations.cancelWorkflow) throw new BadRequestException('Cancelling workflow runs is not supported by this platform');
                    await plugin.operations.cancelWorkflow(ctx, input.repositoryFullName, input.runId);
                }
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.workflows)
    workflows() {
        return implement(codeHostContract.workflows).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listWorkflows) return null;
            return { workflows: await plugin.operations.listWorkflows(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.releases)
    releases() {
        return implement(codeHostContract.releases).handler(async ({ input }) => {
            if (!input.repositoryFullName) return null;
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listReleases) return null;
            return { releases: await plugin.operations.listReleases(ctx, input.repositoryFullName, input.limit) };
        });
    }

    /** Publishing a release is a write anyone reading the repository sees, so it is administrator-only like settings. */
    @RequireRole('admin')
    @Implement(codeHostContract.createRelease)
    createRelease() {
        return implement(codeHostContract.createRelease).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.createRelease) throw new BadRequestException(`${plugin.manifest.name} cannot publish releases from here`);
            try {
                const release = await plugin.operations.createRelease(ctx, input.repositoryFullName, {
                    tag: input.tag,
                    ...(input.name ? { name: input.name } : {}),
                    ...(input.body ? { body: input.body } : {}),
                    draft: input.draft,
                    prerelease: input.prerelease,
                });
                return { ok: true, message: null, release };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), release: null };
            }
        });
    }

    @Implement(codeHostContract.deployments)
    deployments() {
        return implement(codeHostContract.deployments).handler(async ({ input }) => {
            if (!input.repositoryFullName) return null;
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listDeployments) return null;
            return { deployments: await plugin.operations.listDeployments(ctx, input.repositoryFullName, input.limit) };
        });
    }

    @Implement(codeHostContract.dispatchWorkflow)
    dispatchWorkflow() {
        return implement(codeHostContract.dispatchWorkflow).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.dispatchWorkflow) throw new BadRequestException(`${plugin.manifest.name} cannot dispatch workflows from here`);
            try {
                const run = await plugin.operations.dispatchWorkflow(ctx, input.repositoryFullName, {
                    workflowId: input.workflowId,
                    ref: input.ref,
                    ...(input.inputs ? { inputs: input.inputs } : {}),
                });
                return { ok: true, message: null, runId: run.runId, url: run.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), runId: null, url: null };
            }
        });
    }

    @Implement(codeHostContract.runJobs)
    runJobs() {
        return implement(codeHostContract.runJobs).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.runJobs) return null;
            return { jobs: await plugin.operations.runJobs(ctx, input.repositoryFullName, input.runId) };
        });
    }

    @Implement(codeHostContract.runLogs)
    runLogs() {
        return implement(codeHostContract.runLogs).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.failedJobLogs) return null;
            return await plugin.operations.failedJobLogs(ctx, input.repositoryFullName, input.runId, {
                ...(input.jobId ? { jobId: input.jobId } : {}),
                ...(input.maxChars ? { maxChars: input.maxChars } : {}),
            });
        });
    }

    @Implement(codeHostContract.checks)
    checks() {
        return implement(codeHostContract.checks).handler(async ({ input }) => {
            // The smoke test calls every GET with no input; without a ref there is nothing to list.
            if (!input.repositoryFullName || !input.ref) return null;
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listCheckRuns) return null;
            return { ref: input.ref, checks: await plugin.operations.listCheckRuns(ctx, input.repositoryFullName, input.ref) };
        });
    }

    @Implement(codeHostContract.checkAnnotations)
    checkAnnotations() {
        return implement(codeHostContract.checkAnnotations).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listCheckAnnotations) return null;
            return await plugin.operations.listCheckAnnotations(ctx, input.repositoryFullName, input.checkRunId);
        });
    }

    @Implement(codeHostContract.pullRequestReviews)
    pullRequestReviews() {
        return implement(codeHostContract.pullRequestReviews).handler(async ({ input }) => {
            if (!input.repositoryFullName) return null;
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listPullRequestReviews) return null;
            return { reviews: await plugin.operations.listPullRequestReviews(ctx, input.repositoryFullName, input.limit) };
        });
    }

    @Implement(codeHostContract.reviewThreads)
    reviewThreads() {
        return implement(codeHostContract.reviewThreads).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listReviewThreads) return null;
            return { threads: await plugin.operations.listReviewThreads(ctx, input.repositoryFullName, input.number) };
        });
    }

    @Implement(codeHostContract.replyReviewThread)
    replyReviewThread() {
        return implement(codeHostContract.replyReviewThread).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.replyToReviewThread) throw new BadRequestException(`${plugin.manifest.name} cannot reply in review threads`);
            try {
                const reply = await plugin.operations.replyToReviewThread(ctx, input.repositoryFullName, input.threadId, input.body);
                return { ok: true, message: null, url: reply.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), url: null };
            }
        });
    }

    @Implement(codeHostContract.resolveReviewThread)
    resolveReviewThread() {
        return implement(codeHostContract.resolveReviewThread).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.setReviewThreadResolved) throw new BadRequestException(`${plugin.manifest.name} cannot resolve review threads`);
            try {
                await plugin.operations.setReviewThreadResolved(ctx, input.repositoryFullName, input.threadId, input.resolved);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.issueLabel)
    issueLabel() {
        return implement(codeHostContract.issueLabel).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.setIssueLabel) throw new BadRequestException(`${plugin.manifest.name} cannot change labels from here`);
            try {
                await plugin.operations.setIssueLabel(ctx, input.repositoryFullName, input.issueNumber, input.label, input.action);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.mergePullRequest)
    mergePullRequest() {
        return implement(codeHostContract.mergePullRequest).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.mergePullRequest) throw new BadRequestException(`${plugin.manifest.name} cannot merge pull requests from here`);
            try {
                await plugin.operations.mergePullRequest(ctx, input.repositoryFullName, input.number, { method: input.method, title: input.title ?? null, message: input.message ?? null });
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.setItemState)
    setItemState() {
        return implement(codeHostContract.setItemState).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.setItemState) throw new BadRequestException(`${plugin.manifest.name} cannot close or reopen items from here`);
            try {
                await plugin.operations.setItemState(ctx, input.repositoryFullName, input.number, input.kind, input.state);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.transferIssue)
    transferIssue() {
        return implement(codeHostContract.transferIssue).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.transferIssue) throw new BadRequestException(`${plugin.manifest.name} cannot transfer issues from here`);
            try {
                const moved = await plugin.operations.transferIssue(ctx, input.repositoryFullName, input.number, input.targetRepository);
                return { ok: true, message: null, url: moved.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), url: null };
            }
        });
    }

    @Implement(codeHostContract.closeIssueWithComment)
    closeIssueWithComment() {
        return implement(codeHostContract.closeIssueWithComment).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.closeIssueWithComment) throw new BadRequestException(`${plugin.manifest.name} cannot close items with a comment from here`);
            try {
                await plugin.operations.closeIssueWithComment(ctx, input.repositoryFullName, input.number, input.kind, input.body);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.assignableUsers)
    assignableUsers() {
        return implement(codeHostContract.assignableUsers).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listAssignableUsers) return null;
            return { users: await plugin.operations.listAssignableUsers(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.assignItem)
    assignItem() {
        return implement(codeHostContract.assignItem).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.setItemAssignee) throw new BadRequestException(`${plugin.manifest.name} cannot change assignees from here`);
            try {
                await plugin.operations.setItemAssignee(ctx, input.repositoryFullName, input.number, input.login, input.action);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.milestones)
    milestones() {
        return implement(codeHostContract.milestones).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listMilestones) return null;
            return { milestones: await plugin.operations.listMilestones(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.setItemMilestone)
    setItemMilestone() {
        return implement(codeHostContract.setItemMilestone).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.setItemMilestone) throw new BadRequestException(`${plugin.manifest.name} cannot set milestones from here`);
            try {
                await plugin.operations.setItemMilestone(ctx, input.repositoryFullName, input.number, input.kind, input.milestone);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.createIssue)
    createIssue() {
        return implement(codeHostContract.createIssue).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            try {
                const created = plugin.operations?.createIssue
                    ? await plugin.operations.createIssue(ctx, input.repositoryFullName, {
                          title: input.title,
                          body: input.body,
                          labels: input.labels,
                          ...(input.type ? { type: input.type } : {}),
                          ...(input.priority ? { priority: input.priority } : {}),
                          ...(input.assignee ? { assignee: input.assignee } : {}),
                          ...(input.milestone ? { milestone: input.milestone } : {}),
                      })
                    // A work source without operational surfaces (GitLab, Linear) still creates issues through its gateway.
                    : await (await this.workSource(input.platform)).facet.gateway.createIssue(input.repositoryFullName, { title: input.title, body: input.body });
                return { ok: true, message: null, number: created.number, url: created.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), number: null, url: null };
            }
        });
    }

    /** Issue templates and the issue they open: a write like any other issue creation (no role guard). */
    @Implement(codeHostContract.issueTemplates)
    issueTemplates() {
        return implement(codeHostContract.issueTemplates).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listIssueTemplates) return null;
            return { templates: await plugin.operations.listIssueTemplates(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.createIssueFromTemplate)
    createIssueFromTemplate() {
        return implement(codeHostContract.createIssueFromTemplate).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.createIssueFromTemplate) throw new BadRequestException(`${plugin.manifest.name} does not open issues from templates`);
            try {
                const created = await plugin.operations.createIssueFromTemplate(ctx, input.repositoryFullName, {
                    templateId: input.templateId,
                    ...(input.title ? { title: input.title } : {}),
                    ...(input.fields ? { fields: input.fields } : {}),
                    ...(input.labels ? { labels: input.labels } : {}),
                });
                return { ok: true, message: null, number: created.number, url: created.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), number: null, url: null };
            }
        });
    }

    @Implement(codeHostContract.branchProtection)
    branchProtection() {
        return implement(codeHostContract.branchProtection).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.branchProtection) return null;
            const branch = input.branch ?? (await this.defaultBranchOf(input.platform, input.repositoryFullName));
            if (!branch) return null;
            return await plugin.operations.branchProtection(ctx, input.repositoryFullName, branch);
        });
    }

    /** The repository's default branch, when the platform tells it. */
    private async defaultBranchOf(platformId: string | undefined, repositoryFullName: string): Promise<string | null> {
        try {
            const { facet, ctx } = await this.codeHost(platformId);
            return (await facet.listRepositories(ctx)).find((repository) => repository.fullName === repositoryFullName)?.defaultBranch ?? null;
        } catch {
            return null;
        }
    }

    @Implement(codeHostContract.pullRequestApprovalRules)
    pullRequestApprovalRules() {
        return implement(codeHostContract.pullRequestApprovalRules).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.pullRequestApprovalRules) return null;
            return await plugin.operations.pullRequestApprovalRules(ctx, input.repositoryFullName, input.number);
        });
    }

    @Implement(codeHostContract.pullRequestAutoMerge)
    pullRequestAutoMerge() {
        return implement(codeHostContract.pullRequestAutoMerge).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.pullRequestAutoMerge) return null;
            return await plugin.operations.pullRequestAutoMerge(ctx, input.repositoryFullName, input.number);
        });
    }

    /** Auto-merge changes what the host merges without a person, so it is administrator-only like the merge queue. */
    @RequireRole('admin')
    @Implement(codeHostContract.setPullRequestAutoMerge)
    setPullRequestAutoMerge() {
        return implement(codeHostContract.setPullRequestAutoMerge).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.setPullRequestAutoMerge) throw new BadRequestException(`${plugin.manifest.name} cannot change auto-merge from here`);
            try {
                const state = await plugin.operations.setPullRequestAutoMerge(ctx, input.repositoryFullName, input.number, {
                    enabled: input.enabled,
                    ...(input.method ? { method: input.method } : {}),
                });
                return { ok: true, message: null, state };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), state: null };
            }
        });
    }

    @Implement(codeHostContract.triageWorkItems)
    triageWorkItems() {
        return implement(codeHostContract.triageWorkItems).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listTriageItems) return null;
            return { items: await plugin.operations.listTriageItems(ctx, input.repositoryFullName, input.limit) };
        });
    }

    @Implement(codeHostContract.startIssueTriage)
    startIssueTriage() {
        return implement(codeHostContract.startIssueTriage).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const title = input.title?.trim() || `issue #${input.number}`;
            // Dedupe against the issue's current revision, so the same revision is only ever triaged once.
            const revision = await this.issueRevision(platformId, input.repositoryFullName, input.number);
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: input.repositoryFullName,
                sourcePlugin: platformId,
                codePlugin: platformId,
                issueNumber: input.number,
                issueTitle: title,
                issueUrl: input.url ?? null,
                prompt: renderTriagePrompt({ repositoryFullName: input.repositoryFullName, number: input.number, title, url: input.url ?? null }),
                trigger: 'manual',
                triggerActor: actorLabel(),
                role: 'issue_triage',
                targetType: 'issue',
                idempotencyKey: triageRevisionKey(platformId, input.repositoryFullName, input.number, revision ?? String(Date.now())),
            });
            return { jobId: job.id, created };
        });
    }

    /** The issue's revision on its platform, or null when the platform (or GitHub) cannot say right now. */
    private async issueRevision(platformId: string, repositoryFullName: string, number: number): Promise<string | null> {
        try {
            const { plugin, ctx } = await this.platform(platformId);
            return (await plugin.operations?.issueRevision?.(ctx, repositoryFullName, number))?.updatedAt ?? null;
        } catch {
            return null;
        }
    }

    /** One triage job per selected issue, in the order they were selected; a revision already triaged is skipped. */
    @Implement(codeHostContract.bulkTriageIssues)
    bulkTriageIssues() {
        return implement(codeHostContract.bulkTriageIssues).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const results: Array<{ number: number; jobId: string | null; created: boolean; skipped: boolean; reason: string | null }> = [];
            for (const item of bulkTriageOrder(input.issues)) {
                try {
                    const revision = item.updatedAt ?? (await this.issueRevision(platformId, input.repositoryFullName, item.number));
                    if (!revision) {
                        results.push({ number: item.number, jobId: null, created: false, skipped: true, reason: 'its current revision could not be read' });
                        continue;
                    }
                    const title = item.title?.trim() || `issue #${item.number}`;
                    const { job, created } = await this.jobs.createJob({
                        repositoryFullName: input.repositoryFullName,
                        sourcePlugin: platformId,
                        codePlugin: platformId,
                        issueNumber: item.number,
                        issueTitle: title,
                        issueUrl: item.url ?? null,
                        prompt: renderTriagePrompt({ repositoryFullName: input.repositoryFullName, number: item.number, title, url: item.url ?? null }),
                        trigger: 'manual',
                        triggerActor: actorLabel(),
                        role: 'issue_triage',
                        targetType: 'issue',
                        idempotencyKey: triageRevisionKey(platformId, input.repositoryFullName, item.number, revision),
                    });
                    results.push({
                        number: item.number,
                        jobId: job.id,
                        created,
                        skipped: !created,
                        reason: created ? null : 'already triaged for this revision',
                    });
                } catch (error) {
                    // Partial failure: the rest of the selection still runs, and this issue says why it did not.
                    results.push({ number: item.number, jobId: null, created: false, skipped: false, reason: error instanceof Error ? error.message : String(error) });
                }
            }
            return { results };
        });
    }

    /** Parsed triage blocks of succeeded triage jobs: the newest per issue, ready to be applied in one click. */
    @Implement(codeHostContract.triageSuggestions)
    triageSuggestions() {
        return implement(codeHostContract.triageSuggestions).handler(async ({ input }) => {
            if (!input.repositoryFullName) return null;
            const { jobs } = await this.jobs.list({ repositoryFullName: input.repositoryFullName, limit: Math.min(Math.max(1, input.limit), 200), sortBy: 'updatedAt', sortOrder: 'desc' });
            const suggestions: Array<{ number: number; jobId: string; priority: 'P0' | 'P1' | 'P2' | 'P3'; labels: string[]; assignee: string | null; rationale: string; resultAt: string }> = [];
            const seen = new Set<number>();
            for (const job of jobs) {
                if (job.role !== 'issue_triage' || job.state !== 'SUCCEEDED' || !job.issueNumber || seen.has(job.issueNumber)) continue;
                const parsed = parseTriageBlock(job.resultSummary);
                if (!parsed) continue;
                seen.add(job.issueNumber);
                suggestions.push({ number: job.issueNumber, jobId: job.id, ...parsed, resultAt: job.updatedAt.toISOString() });
                if (suggestions.length >= input.limit) break;
            }
            return { suggestions };
        });
    }

    /** One-click review: a code_reviewer job for this pull request, deduplicated per repository, PR and head commit. */
    @Implement(codeHostContract.reviewPullRequestNow)
    reviewPullRequestNow() {
        return implement(codeHostContract.reviewPullRequestNow).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const title = input.title?.trim() || `pull request #${input.number}`;
            const headSha = await this.pullRequestHeadSha(platformId, input.repositoryFullName, input.number);
            if (!headSha) throw new BadRequestException('Could not read the head commit of this pull request; check that the platform is connected and the pull request exists');
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: input.repositoryFullName,
                sourcePlugin: platformId,
                codePlugin: platformId,
                issueNumber: input.number,
                issueTitle: `Review pull request #${input.number}${input.title?.trim() ? `: ${title}` : ''}`,
                issueUrl: input.url ?? null,
                trigger: 'manual',
                triggerActor: actorLabel(),
                role: 'code_reviewer',
                targetType: 'pull_request',
                target: { type: 'pull_request', number: input.number },
                // One review per head commit: a new push is a new change and starts one.
                idempotencyKey: `review_now:${platformId}:${input.repositoryFullName}:${input.number}:${headSha}`,
            });
            return { jobId: job.id, created };
        });
    }

    private async pullRequestHeadSha(platformId: string, repositoryFullName: string, number: number): Promise<string | null> {
        const { plugin } = await this.platform(platformId);
        const gateway = plugin.codeHost?.gateway;
        if (gateway?.insight) {
            const detail = await gateway.insight.getPullRequest({ repository: repositoryFullName, number }).catch(() => null);
            if (detail?.headSha) return detail.headSha;
        }
        if (gateway?.review?.diff) {
            const diff = await gateway.review.diff(repositoryFullName, number).catch(() => null);
            return diff?.headSha ?? null;
        }
        return null;
    }

    private async pullRequestDetail(platformId: string, repositoryFullName: string, number: number) {
        const { plugin } = await this.platform(platformId);
        return (await plugin.codeHost?.gateway.insight?.getPullRequest({ repository: repositoryFullName, number }).catch(() => null)) ?? null;
    }

    private settingScope(platformId: string, repositoryFullName: string): string {
        return `${platformId}:${repositoryFullName}`;
    }

    private async mergeQueue(platformId: string, repositoryFullName: string): Promise<number[]> {
        const raw = await this.settings.getValue<string[]>('github.mergeQueue', this.settingScope(platformId, repositoryFullName)).catch(() => []);
        return normalizeMergeQueue(Array.isArray(raw) ? raw : []);
    }

    /** Persists the queue and keeps the background worker's repository index in step. Both writes are audited by settings. */
    private async saveMergeQueue(platformId: string, repositoryFullName: string, queue: readonly number[]): Promise<void> {
        const scope = this.settingScope(platformId, repositoryFullName);
        await this.settings.set('github.mergeQueue', scope, [...queue].map(String), actorLabel());
        const raw = await this.settings.getValue<string[]>('github.mergeQueueRepositories', 'global').catch(() => []);
        const known = Array.isArray(raw) ? raw : [];
        const next = (queue.length ? [...new Set([...known, scope])] : known.filter((entry) => entry !== scope)).slice(0, 200);
        if (next.length !== known.length || next.some((entry, index) => entry !== known[index])) {
            await this.settings.set('github.mergeQueueRepositories', 'global', next, actorLabel());
        }
    }

    /** One click resolution: one issue_solver job per repository, PR and head commit while the host says it conflicts. */
    @Implement(codeHostContract.resolveConflicts)
    resolveConflicts() {
        return implement(codeHostContract.resolveConflicts).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const detail = await this.pullRequestDetail(platformId, input.repositoryFullName, input.number);
            if (!detail) return { jobId: null, created: false, message: 'The pull request could not be read; check that the platform is connected and the pull request exists' };
            const decision = decideConflictResolution({ mergeable: detail.mergeable ?? null, headSha: detail.headSha ?? null });
            if (decision.action === 'skip') return { jobId: null, created: false, message: decision.reason };
            const title = input.title?.trim() || detail.title || `pull request #${input.number}`;
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: input.repositoryFullName,
                sourcePlugin: platformId,
                codePlugin: platformId,
                issueNumber: input.number,
                issueTitle: `Resolve conflicts on pull request #${input.number}: ${title}`,
                issueUrl: input.url ?? detail.url ?? null,
                prompt: renderConflictPrompt({ repositoryFullName: input.repositoryFullName, number: input.number, title, url: input.url ?? detail.url ?? null, baseRef: detail.baseRef, headSha: decision.headSha }),
                trigger: 'manual',
                triggerActor: actorLabel(),
                role: 'issue_solver',
                targetType: 'pull_request',
                target: { type: 'pull_request', number: input.number },
                idempotencyKey: conflictJobKey(platformId, input.repositoryFullName, input.number, decision.headSha),
            });
            return { jobId: job.id, created, message: created ? null : 'this head commit already has a conflict resolution job' };
        });
    }

    @Implement(codeHostContract.mergeQueue)
    mergeQueueList() {
        return implement(codeHostContract.mergeQueue).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const queue = await this.mergeQueue(platformId, input.repositoryFullName);
            const entries = await Promise.all(
                queue.map(async (number, position) => {
                    const detail = await this.pullRequestDetail(platformId, input.repositoryFullName, number);
                    const checks = (detail?.checks ?? null) as MergeQueueChecks;
                    return {
                        number,
                        position,
                        title: detail?.title ?? null,
                        url: detail?.url ?? null,
                        mergeable: detail?.mergeable ?? null,
                        checks: checks === 'success' || checks === 'failure' || checks === 'pending' || checks === 'none' ? checks : null,
                        status: detail ? mergeQueueEntryStatus({ state: detail.state, mergeable: detail.mergeable ?? null, checks }) : ('unknown' as const),
                    };
                }),
            );
            return { repository: input.repositoryFullName, entries };
        });
    }

    /** Queue writes change what the platform merges without a person, so they are administrator-only like settings. */
    @RequireRole('admin')
    @Implement(codeHostContract.updateMergeQueue)
    updateMergeQueue() {
        return implement(codeHostContract.updateMergeQueue).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const current = await this.mergeQueue(platformId, input.repositoryFullName);
            const next =
                input.action === 'add'
                    ? addToMergeQueue(current, input.number)
                    : input.action === 'remove'
                      ? removeFromMergeQueue(current, input.number)
                      : moveInMergeQueue(current, input.number, input.toIndex ?? current.length - 1);
            await this.saveMergeQueue(platformId, input.repositoryFullName, next);
            return { entries: next };
        });
    }

    /** Open pull requests whose newest review job is older than the SLA; the action to re-review uses reviewPullRequestNow. */
    @Implement(codeHostContract.reviewSla)
    reviewSla() {
        return implement(codeHostContract.reviewSla).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const configured = input.thresholdHours ?? Number(await this.settings.getValue<number>('github.reviewSlaHours', this.settingScope(platformId, input.repositoryFullName)).catch(() => 24));
            const thresholdHours = Math.min(720, Math.max(1, Number.isFinite(configured) ? Math.trunc(configured) : 24));
            const { jobs } = await this.jobs.list({ repositoryFullName: input.repositoryFullName, limit: 500, sortBy: 'createdAt', sortOrder: 'desc' });
            const reviewJobs = jobs
                .filter((job) => job.role === 'code_reviewer' && job.targetType === 'pull_request')
                .map((job) => ({ number: job.issueNumber, title: job.issueTitle, jobId: job.id, createdAt: job.createdAt }));
            const rows = reviewSlaRows(reviewJobs, thresholdHours);
            let openPulls: Array<{ number: number; url: string }> | null = null;
            try {
                const { facet, ctx } = await this.workSource(platformId);
                openPulls = (await facet.listWorkItems(ctx, input.repositoryFullName, 'pull_request')).map((item) => ({ number: item.number, url: item.url }));
            } catch {
                // Without the open list the SLA still reports the newest review per PR.
            }
            const urls = new Map((openPulls ?? []).map((pull) => [pull.number, pull.url]));
            const open = openPulls ? new Set(openPulls.map((pull) => pull.number)) : null;
            return {
                thresholdHours,
                reviews: rows.filter((row) => !open || open.has(row.number)).map((row) => ({ ...row, url: urls.get(row.number) ?? null })),
            };
        });
    }

    /** Read-only: where each open item sits between triage and merge, derived from its jobs and the host's PR state. */
    @Implement(codeHostContract.lifecycle)
    lifecycle() {
        return implement(codeHostContract.lifecycle).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const { facet, ctx } = await this.workSource(platformId);
            const [issues, pulls] = await Promise.all([
                facet.listWorkItems(ctx, input.repositoryFullName, 'issue').catch(() => []),
                facet.listWorkItems(ctx, input.repositoryFullName, 'pull_request').catch(() => []),
            ]);
            const items = [
                ...issues.map(({ body: _body, ...item }) => ({ ...item, kind: 'issue' as const })),
                ...pulls.map(({ body: _body, ...item }) => ({ ...item, kind: 'pull_request' as const })),
            ].slice(0, input.limit);

            const { jobs } = await this.jobs.list({ repositoryFullName: input.repositoryFullName, limit: 500, sortBy: 'createdAt', sortOrder: 'desc' });
            let assigned = new Set<number>();
            try {
                const { plugin } = await this.platform(platformId);
                assigned = new Set((await plugin.operations?.listTriageItems?.(ctx, input.repositoryFullName, 100))?.filter((item) => item.assignees.length > 0).map((item) => item.number) ?? []);
            } catch {
                // No triage list: assignment simply stays pending.
            }

            // The PR state of a merged or closed PR is only known by asking for the PRs the jobs opened (bounded).
            const states = new Map<number, 'open' | 'closed' | 'merged'>();
            const numbers = [...new Set(jobs.map((job) => prNumberFromUrl(job.pullRequestUrl)).filter((number): number is number => number !== null))].slice(0, 10);
            await Promise.all(
                numbers.map(async (number) => {
                    const detail = await this.pullRequestDetail(platformId, input.repositoryFullName, number);
                    if (detail) states.set(number, detail.state);
                }),
            );
            return {
                items: items.map((item) => {
                    const itemJobs = jobs.filter((job) => job.issueNumber === item.number);
                    const opened = [...new Set(itemJobs.map((job) => prNumberFromUrl(job.pullRequestUrl)).filter((number): number is number => number !== null))];
                    const openedStates = opened.map((number) => states.get(number)).filter((state): state is 'open' | 'closed' | 'merged' => Boolean(state));
                    const pullRequestState: 'open' | 'closed' | 'merged' | null =
                        openedStates.includes('merged') ? 'merged' : openedStates.includes('open') ? 'open' : openedStates.includes('closed') ? 'closed' : item.kind === 'pull_request' ? 'open' : null;
                    return {
                        number: item.number,
                        kind: item.kind,
                        title: item.title,
                        url: item.url,
                        stages: deriveLifecycle({
                            jobs: itemJobs.map((job) => ({ role: job.role, state: job.state, pullRequestUrl: job.pullRequestUrl })),
                            assigned: assigned.has(item.number),
                            pullRequestState,
                        }),
                    };
                }),
            };
        });
    }

    /** Read-only: the relationships of one issue or pull request, for the compact graph. */
    @Implement(codeHostContract.relationshipGraph)
    relationshipGraph() {
        return implement(codeHostContract.relationshipGraph).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.relationshipGraph) return null;
            return await plugin.operations.relationshipGraph(ctx, input.repositoryFullName, input.number);
        });
    }

    @Implement(codeHostContract.applyIssueTriage)
    applyIssueTriage() {
        return implement(codeHostContract.applyIssueTriage).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.applyIssueTriage) throw new BadRequestException(`${plugin.manifest.name} cannot apply a triage from here`);
            try {
                const results = await plugin.operations.applyIssueTriage(ctx, input.repositoryFullName, input.number, {
                    labels: input.labels,
                    assignee: input.assignee ?? null,
                    priorityLabel: input.priorityLabel ?? null,
                });
                return { results };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                throw new BadRequestException(error instanceof Error ? error.message : String(error));
            }
        });
    }

    @Implement(codeHostContract.duplicateIssues)
    duplicateIssues() {
        return implement(codeHostContract.duplicateIssues).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.findDuplicateIssues) throw new BadRequestException(`${plugin.manifest.name} cannot compare issues`);
            return {
                issues: await plugin.operations.findDuplicateIssues(ctx, input.repositoryFullName, {
                    title: input.title,
                    ...(input.body !== undefined ? { body: input.body } : {}),
                    ...(input.number !== undefined ? { number: input.number } : {}),
                    limit: input.limit,
                }),
            };
        });
    }

    @Implement(codeHostContract.projectFields)
    projectFields() {
        return implement(codeHostContract.projectFields).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listProjectFields) return null;
            return await plugin.operations.listProjectFields(ctx, input.repositoryFullName, { after: input.after ?? null });
        });
    }

    @Implement(codeHostContract.setProjectItemField)
    setProjectItemField() {
        return implement(codeHostContract.setProjectItemField).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.setProjectItemFieldValue) throw new BadRequestException(`${plugin.manifest.name} cannot change board fields from here`);
            try {
                await plugin.operations.setProjectItemFieldValue(ctx, input.repositoryFullName, {
                    number: input.number,
                    kind: input.kind,
                    projectId: input.projectId,
                    fieldId: input.fieldId,
                    value: input.value,
                });
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.bulkMoveProjectItems)
    bulkMoveProjectItems() {
        return implement(codeHostContract.bulkMoveProjectItems).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.bulkSetProjectItemFieldValue) throw new BadRequestException(`${plugin.manifest.name} cannot change board fields from here`);
            const results = await plugin.operations.bulkSetProjectItemFieldValue(ctx, input.repositoryFullName, {
                items: input.items,
                projectId: input.projectId,
                fieldId: input.fieldId,
                value: input.value,
            });
            return { results };
        });
    }

    /** Creating board content is a write: it is administrator-only, and a refused board permission is reported. */
    @RequireRole('admin')
    @Implement(codeHostContract.addProjectItem)
    addProjectItem() {
        return implement(codeHostContract.addProjectItem).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.addProjectItem) throw new BadRequestException(`${plugin.manifest.name} cannot add items to a project board from here`);
            try {
                const result = await plugin.operations.addProjectItem(ctx, input.repositoryFullName, {
                    projectId: input.projectId,
                    ...(input.number ? { number: input.number } : {}),
                    ...(input.kind ? { kind: input.kind } : {}),
                    ...(input.title ? { title: input.title } : {}),
                    ...(input.body ? { body: input.body } : {}),
                    fieldDefaults: input.fieldDefaults,
                });
                return { ok: true, message: null, ...result };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), itemId: null, url: null, draft: false, notes: [] };
            }
        });
    }

    @Implement(codeHostContract.moveProjectItem)
    moveProjectItem() {
        return implement(codeHostContract.moveProjectItem).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.moveProjectItem) throw new BadRequestException(`${plugin.manifest.name} cannot move items on a project board from here`);
            try {
                await plugin.operations.moveProjectItem(ctx, input.repositoryFullName, {
                    number: input.number,
                    kind: input.kind,
                    projectId: input.projectId,
                    fieldId: input.fieldId,
                    optionId: input.optionId,
                });
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.submitPullRequestReview)
    submitPullRequestReview() {
        return implement(codeHostContract.submitPullRequestReview).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.submitPullRequestReview) throw new BadRequestException(`${plugin.manifest.name} cannot submit pull request reviews from here`);
            try {
                const review = await plugin.operations.submitPullRequestReview(ctx, input.repositoryFullName, input.number, {
                    event: input.event === 'approve' ? 'APPROVE' : input.event === 'request_changes' ? 'REQUEST_CHANGES' : 'COMMENT',
                    ...(input.body?.trim() ? { body: input.body.trim() } : {}),
                });
                return { ok: true, message: null, state: review.state, url: review.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), state: null, url: null };
            }
        });
    }

    @Implement(codeHostContract.revokePullRequestReview)
    revokePullRequestReview() {
        return implement(codeHostContract.revokePullRequestReview).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.revokePullRequestReview) throw new BadRequestException(`${plugin.manifest.name} cannot withdraw a review from here`);
            try {
                await plugin.operations.revokePullRequestReview(ctx, input.repositoryFullName, input.number);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.codeOwners)
    codeOwners() {
        return implement(codeHostContract.codeOwners).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.suggestCodeOwners) return null;
            return await plugin.operations.suggestCodeOwners(ctx, input.repositoryFullName, {
                ...(input.ref ? { ref: input.ref } : {}),
                ...(input.number ? { number: input.number } : {}),
            });
        });
    }

    @Implement(codeHostContract.requestReviewers)
    requestReviewers() {
        return implement(codeHostContract.requestReviewers).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.requestPullRequestReviewers) throw new BadRequestException(`${plugin.manifest.name} cannot request reviewers from here`);
            try {
                const result = await plugin.operations.requestPullRequestReviewers(ctx, input.repositoryFullName, input.number, [...new Set(input.logins)]);
                return { ok: true, message: result.message, requested: result.requested };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), requested: [] };
            }
        });
    }

    @Implement(codeHostContract.investigateRun)
    investigateRun() {
        return implement(codeHostContract.investigateRun).handler(async ({ input }) => {
            const label = input.name?.trim() || `run ${input.runId}`;
            const platformId = input.platform ?? (await this.registry.defaultPlatformId());
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: input.repositoryFullName,
                sourcePlugin: platformId,
                codePlugin: platformId,
                issueNumber: 0,
                issueTitle: `Investigate workflow run: ${label}`,
                prompt: [
                    `Investigate the failing GitHub Actions workflow run "${label}" (run ${input.runId})${input.url ? `: ${input.url}` : ''}.`,
                    'Read the workflow file and the code it exercises, explain why it failed with evidence, and say what to change. Do not modify the repository.',
                    ...(input.logExcerpt?.trim() ? ['The failing job log excerpt follows; use it as evidence:', '```', input.logExcerpt.trim(), '```'] : []),
                    'Use `knowledge_write` to leave the durable findings in this project\'s Project notes.',
                ].join('\n'),
                trigger: 'manual',
                triggerActor: actorLabel(),
                role: 'investigator',
                targetType: 'task',
                target: { type: 'task', workflowRun: { id: input.runId, name: label, url: input.url ?? null } },
                idempotencyKey: `actions:${input.repositoryFullName}:${input.runId}`,
            });
            return { jobId: job.id, created };
        });
    }

    @Implement(codeHostContract.discussions)
    discussions() {
        return implement(codeHostContract.discussions).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listDiscussions) return null;
            return { discussions: await plugin.operations.listDiscussions(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.discussionTriage)
    discussionTriage() {
        return implement(codeHostContract.discussionTriage).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listDiscussionTriage) return null;
            return { discussions: await plugin.operations.listDiscussionTriage(ctx, input.repositoryFullName, { olderThanDays: input.olderThanDays }) };
        });
    }

    @Implement(codeHostContract.draftDiscussionReply)
    draftDiscussionReply() {
        return implement(codeHostContract.draftDiscussionReply).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.draftDiscussionReply) throw new BadRequestException(`${plugin.manifest.name} cannot draft discussion replies`);
            return await plugin.operations.draftDiscussionReply(ctx, input.repositoryFullName, input.discussionNumber);
        });
    }

    @Implement(codeHostContract.discussionCategories)
    discussionCategories() {
        return implement(codeHostContract.discussionCategories).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.discussionCategories) return null;
            return { categories: await plugin.operations.discussionCategories(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.createDiscussion)
    createDiscussion() {
        return implement(codeHostContract.createDiscussion).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.createDiscussion) throw new BadRequestException(`${plugin.manifest.name} cannot create discussions`);
            try {
                const created = await plugin.operations.createDiscussion(ctx, input.repositoryFullName, { categoryId: input.categoryId, title: input.title, body: input.body });
                return { ok: true, message: null, url: created.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), url: null };
            }
        });
    }

    @Implement(codeHostContract.replyToDiscussion)
    replyToDiscussion() {
        return implement(codeHostContract.replyToDiscussion).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.replyToDiscussion) throw new BadRequestException(`${plugin.manifest.name} cannot reply in discussions`);
            try {
                await plugin.operations.replyToDiscussion(ctx, input.repositoryFullName, input.discussionNumber, input.body);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.resolveSecretScanningAlert)
    resolveSecretScanningAlert() {
        return implement(codeHostContract.resolveSecretScanningAlert).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.resolveSecretScanningAlert) throw new BadRequestException(`${plugin.manifest.name} cannot resolve secret-scanning alerts`);
            try {
                await plugin.operations.resolveSecretScanningAlert(ctx, input.repositoryFullName, input.alertNumber, input.resolution);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.dismissCodeScanningAlert)
    dismissCodeScanningAlert() {
        return implement(codeHostContract.dismissCodeScanningAlert).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.dismissCodeScanningAlert) throw new BadRequestException(`${plugin.manifest.name} cannot dismiss code-scanning alerts`);
            try {
                await plugin.operations.dismissCodeScanningAlert(ctx, input.repositoryFullName, input.alertNumber, input.reason);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.dismissDependabotAlert)
    dismissDependabotAlert() {
        return implement(codeHostContract.dismissDependabotAlert).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.dismissDependabotAlert) throw new BadRequestException(`${plugin.manifest.name} cannot dismiss Dependabot alerts`);
            try {
                await plugin.operations.dismissDependabotAlert(ctx, input.repositoryFullName, input.alertNumber, input.reason);
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.transitions)
    transitions() {
        return implement(codeHostContract.transitions).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.listTransitions) return null;
            return { transitions: await plugin.operations.listTransitions(ctx, input.repositoryFullName, input.number) };
        });
    }

    @Implement(codeHostContract.transitionItem)
    transitionItem() {
        return implement(codeHostContract.transitionItem).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.transitionItem) throw new BadRequestException(`${plugin.manifest.name} cannot move tickets through a workflow from here`);
            try {
                await plugin.operations.transitionItem(ctx, input.repositoryFullName, input.number, {
                    transitionId: input.transitionId,
                    ...(input.comment?.trim() ? { comment: input.comment.trim() } : {}),
                });
                return { ok: true, message: null };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
        });
    }

    @Implement(codeHostContract.addWorkItemComment)
    addWorkItemComment() {
        return implement(codeHostContract.addWorkItemComment).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.addIssueComment) throw new BadRequestException(`${plugin.manifest.name} cannot post ticket comments from here`);
            try {
                const comment = await plugin.operations.addIssueComment(ctx, input.repositoryFullName, input.number, input.body);
                return { ok: true, message: null, url: comment.url };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), url: null };
            }
        });
    }

    /** The item's current status on its own platform; a platform that cannot say gives null. */
    private async itemStatusOf(platformId: string, scope: string, number: number): Promise<string | null> {
        try {
            const { facet } = await this.registry.workSource(platformId);
            return (await facet.gateway.itemStatus?.(scope, number)) ?? null;
        } catch {
            return null;
        }
    }

    /**
     * Create (once) a mirrored ticket on another linked platform. The record is stored by both plugins, so either side
     * answers the status; a link comment on each side keeps the pair visible to people reading the platform.
     */
    @Implement(codeHostContract.mirrorTicket)
    mirrorTicket() {
        return implement(codeHostContract.mirrorTicket).handler(async ({ input }) => {
            const source = await this.workSource(input.platform);
            if (source.plugin.manifest.id === input.targetPlatform && input.repositoryFullName === input.targetScope) {
                throw new BadRequestException('A ticket cannot be mirrored onto itself');
            }
            const item = await source.facet.gateway.getIssue(input.repositoryFullName, input.number);
            if (!item) throw new BadRequestException(`Ticket ${input.repositoryFullName}#${input.number} was not found`);
            const target = await this.registry.workSource(input.targetPlatform);
            const existing = await source.ctx.store.get<TicketMirrorRecord>(mirrorStoreKey(input.repositoryFullName, input.number));
            if (existing && existing.targetPlatform === target.plugin.manifest.id) {
                // Deduplicated by the target still being there: a deleted mirror is created again.
                const alive = await target.facet.gateway.getIssue(existing.targetScope, existing.targetNumber).catch(() => null);
                if (alive) {
                    return {
                        ok: true,
                        message: 'Already mirrored',
                        deduped: true,
                        target: { platform: existing.targetPlatform, scope: existing.targetScope, number: existing.targetNumber, url: existing.targetUrl ?? '' },
                    };
                }
            }
            const sourceRef = source.facet.gateway.formatRef(input.repositoryFullName, input.number);
            const created = await target.facet.gateway.createIssue(input.targetScope, {
                title: `[${sourceRef}] ${item.title}`.slice(0, 300),
                body: mirrorTicketBody({
                    body: item.body,
                    ref: sourceRef,
                    platformName: source.plugin.manifest.name,
                }),
            });
            const record: TicketMirrorRecord = {
                platform: source.plugin.manifest.id,
                scope: input.repositoryFullName,
                number: input.number,
                url: null,
                ref: sourceRef,
                platformName: source.plugin.manifest.name,
                targetPlatform: target.plugin.manifest.id,
                targetScope: input.targetScope,
                targetNumber: created.number,
                targetUrl: created.url,
                targetRef: target.facet.gateway.formatRef(input.targetScope, created.number),
                targetPlatformName: target.plugin.manifest.name,
                createdAt: new Date().toISOString(),
            };
            const marker = mirrorCommentMarker(record);
            await source.ctx.store.set(mirrorStoreKey(input.repositoryFullName, input.number), record);
            await target.ctx.store.set(mirrorStoreKey(input.targetScope, created.number), record);
            // Best effort: the mirror exists even when a link comment cannot be posted.
            await source.facet.gateway
                .upsertComment(input.repositoryFullName, input.number, marker, `Mirrored to **${record.targetRef}** on ${record.targetPlatformName}: ${created.url}`)
                .catch(() => null);
            await target.facet.gateway
                .upsertComment(input.targetScope, created.number, marker, `Mirrored from **${sourceRef}** on ${source.plugin.manifest.name}. Its status is shown on both tickets.`)
                .catch(() => null);
            return {
                ok: true,
                message: null,
                deduped: false,
                target: { platform: record.targetPlatform, scope: record.targetScope, number: record.targetNumber, url: created.url },
            };
        });
    }

    @Implement(codeHostContract.mirrorStatus)
    mirrorStatus() {
        return implement(codeHostContract.mirrorStatus).handler(async ({ input }) => {
            const platformId = input.platform ?? (await this.registry.defaultPlatformId('work-source'));
            const { ctx } = await this.workSource(platformId);
            const status = await this.itemStatusOf(platformId, input.repositoryFullName, input.number);
            const record = await ctx.store.get<TicketMirrorRecord>(mirrorStoreKey(input.repositoryFullName, input.number));
            if (!record) return { status, mirrors: [] };
            const onSource = record.platform === platformId && record.scope === input.repositoryFullName && record.number === input.number;
            const otherPlatform = onSource ? record.targetPlatform : record.platform;
            const otherScope = onSource ? record.targetScope : record.scope;
            const otherNumber = onSource ? record.targetNumber : record.number;
            const otherUrl = onSource ? record.targetUrl : record.url;
            return {
                status,
                mirrors: [
                    {
                        platform: otherPlatform,
                        repositoryFullName: otherScope,
                        number: otherNumber,
                        url: otherUrl,
                        status: await this.itemStatusOf(otherPlatform, otherScope, otherNumber),
                    },
                ],
            };
        });
    }

    /**
     * Health of each enabled integration: what the plugin says about auth and permissions, plus the last webhook delivery
     * and recent refusals from the delivery log. Read-only.
     */
    @Implement(codeHostContract.health)
    health() {
        return implement(codeHostContract.health).handler(async ({ input }) => {
            const rows: Array<{
                platform: string;
                platformName: string;
                auth: { ok: boolean; message: string };
                webhook: { event: string; outcome: string | null; reason: string | null; receivedAt: string } | null;
                permissions: { granted: string[]; gaps: Array<{ permission: string; effect: string }> };
                recentErrors: Array<{ at: string; message: string }>;
            }> = [];
            const ids = input.platform ? [input.platform] : this.registry.platforms().map(({ plugin }) => plugin.manifest.id);
            for (const id of ids) {
                const entry = this.registry.get(id);
                if (!entry) continue;
                const enabled = await this.registry.isEnabled(id);
                let report: PlatformHealthReport = {
                    auth: { ok: false, message: enabled ? 'This platform does not report its health' : 'This platform is turned off' },
                    permissions: { granted: [], gaps: [] },
                    notes: [],
                };
                if (enabled) {
                    const ctx = await this.registry.context(id);
                    const plugin = entry.plugin as PlatformPlugin;
                    report = (await plugin.health?.(ctx).catch((error: unknown) => ({
                        auth: { ok: false, message: error instanceof Error ? error.message : String(error) },
                        permissions: { granted: [], gaps: [] },
                        notes: [],
                    }))) ?? report;
                }
                const recent = await this.deliveries.recent({ sourcePlugin: id, limit: 20 });
                const last = recent[0];
                rows.push({
                    platform: id,
                    platformName: entry.plugin.manifest.name,
                    auth: report.auth,
                    webhook: last
                        ? { event: last.event, outcome: last.outcome ?? null, reason: last.reason ?? null, receivedAt: last.receivedAt.toISOString() }
                        : null,
                    permissions: report.permissions,
                    recentErrors: recent
                        .filter((row) => row.outcome === 'rejected' || Boolean(row.reason))
                        .slice(0, 5)
                        .map((row) => ({ at: row.receivedAt.toISOString(), message: row.reason ?? `${row.event} was rejected` })),
                });
            }
            return { platforms: rows };
        });
    }

    /** What each integration is still missing for a repository, and the platform steps that grant it. */
    @Implement(codeHostContract.permissionWizard)
    permissionWizard() {
        return implement(codeHostContract.permissionWizard).handler(async ({ input }) => {
            const ids = input.platform ? [input.platform] : this.registry.platforms().map(({ plugin }) => plugin.manifest.id);
            const rows: Array<{
                platform: string;
                platformName: string;
                scope: string | null;
                granted: string[];
                gaps: Array<{ permission: string; effect: string }>;
                steps: Array<{ title: string; detail: string; url: string | null }>;
                notes: string[];
            }> = [];
            for (const id of ids) {
                const entry = this.registry.get(id);
                if (!entry) continue;
                const plugin = entry.plugin as PlatformPlugin;
                const platformName = plugin.manifest.name;
                if (!(await this.registry.isEnabled(id))) {
                    rows.push({
                        platform: id,
                        platformName,
                        scope: input.repositoryFullName ?? null,
                        granted: [],
                        gaps: [],
                        steps: [{ title: 'Turn the platform on', detail: 'Connect its bot on the Platforms page.', url: null }],
                        notes: ['This platform is turned off.'],
                    });
                    continue;
                }
                const ctx = await this.registry.context(id);
                const report = (await plugin.permissionRequest?.(ctx, input.repositoryFullName ?? null).catch((error: unknown) => ({
                    scope: input.repositoryFullName ?? null,
                    granted: [],
                    gaps: [],
                    steps: [],
                    notes: [error instanceof Error ? error.message : String(error)],
                }))) ?? {
                    scope: input.repositoryFullName ?? null,
                    granted: [],
                    gaps: [],
                    steps: [] as Array<{ title: string; detail: string; url: string | null }>,
                    notes: ['This platform does not describe its permissions.'],
                };
                rows.push({ platform: id, platformName, ...report });
            }
            return { platforms: rows };
        });
    }

    /** The effective App permission for each repository of one platform, with what each missing grant blocks. */
    @Implement(codeHostContract.permissionMatrix)
    permissionMatrix() {
        return implement(codeHostContract.permissionMatrix).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.repositoryPermissions) return null;
            return await plugin.operations.repositoryPermissions(ctx, input.repositoryFullName ?? null);
        });
    }

    @Implement(codeHostContract.scopes)
    scopes() {
        return implement(codeHostContract.scopes).handler(async () => {
            const scopes = [];
            for (const { plugin, ctx } of await this.registry.enabledWith('work-source')) {
                try {
                    for (const scope of (await plugin.workSource!.listScopes(ctx))) {
                        scopes.push({ ...scope, platform: plugin.manifest.id, platformName: plugin.manifest.name });
                    }
                } catch {
                    // One platform being down must not hide the others.
                }
            }
            return { scopes };
        });
    }

    @Implement(codeHostContract.repositories)
    repositories() {
        return implement(codeHostContract.repositories).handler(async ({ input }) => {
            const { facet, ctx } = await this.codeHost(input.platform);
            return { repositories: await facet.listRepositories(ctx) };
        });
    }

    /** Works for the first-run setup session too: it may only set up platforms, and this is how one is turned on. */
    @RequireRole('admin')
    @Implement(codeHostContract.enable)
    enable() {
        return implement(codeHostContract.enable).handler(async ({ input }) => {
            await this.platformToSetUp(input.platform);
            return { enabled: true };
        });
    }

    @Implement(codeHostContract.botCheckName)
    botCheckName() {
        return implement(codeHostContract.botCheckName).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.checkBotName) return { ok: false, reason: `${plugin.manifest.name} does not create bots: connect an existing account instead` };
            return await plugin.checkBotName(ctx, input.name);
        });
    }

    @Implement(codeHostContract.startRegistration)
    startRegistration() {
        return implement(codeHostContract.startRegistration).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.startRegistration) throw new BadRequestException(`${plugin.manifest.name} does not create bots: connect an existing account instead`);
            return await plugin.startRegistration(ctx, input);
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.connectExisting)
    connectExisting() {
        return implement(codeHostContract.connectExisting).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.connect) throw new BadRequestException(`${plugin.manifest.name} cannot connect an existing bot`);
            const missing = plugin.connect.fields.find((field) => field.type !== 'toggle' && field.required && !input.values[field.key]?.trim());
            if (missing) throw new BadRequestException(`${missing.label} is required`);
            const result = await plugin.connect.submit(ctx, input.values);
            // Same as creating the bot through the platform's own flow: the first-run setup access ends and the bot's
            // owner becomes an administrator, so they can sign in right away. Only a platform people sign in with decides that.
            if (plugin.signIn) await this.auth.onAppConnected(plugin.manifest.id, result.bot.ownerLogin);
            this.events.emit('bot', plugin.manifest.id);
            return result;
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.lookupExisting)
    lookupExisting() {
        return implement(codeHostContract.lookupExisting).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.connect?.lookup) throw new BadRequestException(`${plugin.manifest.name} cannot look accounts up`);
            return await plugin.connect.lookup(ctx, input.ref);
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.rotateCredentials)
    rotateCredentials() {
        return implement(codeHostContract.rotateCredentials).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.rotate) throw new BadRequestException(`${plugin.manifest.name} credentials cannot be replaced from here`);
            const missing = plugin.rotate.fields.find((field) => field.type !== 'toggle' && field.required && !input.values[field.key]?.trim());
            if (missing) throw new BadRequestException(`${missing.label} is required`);
            const result = await plugin.rotate.submit(ctx, input.values);
            this.events.emit('bot', plugin.manifest.id);
            return result;
        });
    }

    @Implement(codeHostContract.setAssignee)
    setAssignee() {
        return implement(codeHostContract.setAssignee).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.setAssignee) throw new BadRequestException(`${plugin.manifest.name} has no account to link`);
            return { bot: await plugin.setAssignee(ctx, input.personId) };
        });
    }

    @Implement(codeHostContract.disconnectSpeaker)
    disconnectSpeaker() {
        return implement(codeHostContract.disconnectSpeaker).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            await plugin.speakingAccount?.disconnect(ctx);
            return { disconnected: true };
        });
    }

    @Implement(codeHostContract.refresh)
    refresh() {
        return implement(codeHostContract.refresh).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            return await plugin.sync(ctx);
        });
    }

    @Implement(codeHostContract.people)
    people() {
        return implement(codeHostContract.people).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            return { people: await facet.listPeople(ctx) };
        });
    }

    @Implement(codeHostContract.workItems)
    workItems() {
        return implement(codeHostContract.workItems).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            const items = await facet.listWorkItems(ctx, input.repositoryFullName, input.kind);
            return { items: items.map(({ body: _body, ...item }) => item) };
        });
    }

    /** One query across every enabled work source, bounded per platform; a platform that refuses is reported, not fatal. */
    @Implement(codeHostContract.search)
    search() {
        return implement(codeHostContract.search).handler(async ({ input }) => {
            const entries = input.platform ? [await this.workSource(input.platform)] : await this.registry.enabledWith('work-source');
            const groups = await Promise.all(
                entries.map(async ({ plugin, ctx }) => {
                    const platform = plugin.manifest.id;
                    const platformName = plugin.manifest.name;
                    const facet = plugin.workSource;
                    if (!facet?.search) return { platform, platformName, items: [], notes: ['This platform has no search.'], error: null };
                    try {
                        const result = await facet.search(ctx, { query: input.query, limit: input.limit });
                        return { platform, platformName, items: result.items.slice(0, input.limit), notes: result.notes, error: null };
                    } catch (error) {
                        return { platform, platformName, items: [], notes: [], error: error instanceof Error ? error.message : String(error) };
                    }
                }),
            );
            return { query: input.query, groups };
        });
    }

    @Implement(codeHostContract.labels)
    labels() {
        return implement(codeHostContract.labels).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            return { labels: await facet.listLabels(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.branches)
    branches() {
        return implement(codeHostContract.branches).handler(async ({ input }) => {
            const { facet, ctx } = await this.codeHost(input.platform);
            return { branches: await facet.listBranches(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.projects)
    projects() {
        return implement(codeHostContract.projects).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            return { projects: facet.listProjects ? await facet.listProjects(ctx) : [] };
        });
    }

    /** The outbound webhook lives in one scoped-settings row: it is a notification rule, not a project setting. */
    private async outboundState(): Promise<{ rowId: string | null; config: OutboundWebhookConfig | null; deliveries: OutboundDeliveryRecord[] }> {
        const row = (await this.scoped.list()).find((entry) => entry.level === 'outbound-webhook');
        const overrides = (row?.overrides ?? {}) as { config?: OutboundWebhookConfig; deliveries?: OutboundDeliveryRecord[] };
        return { rowId: row?.id ?? null, config: overrides.config ?? null, deliveries: Array.isArray(overrides.deliveries) ? overrides.deliveries.slice(0, 50) : [] };
    }

    private async saveOutboundState(state: { rowId: string | null; config: OutboundWebhookConfig | null; deliveries: OutboundDeliveryRecord[] }): Promise<void> {
        const values = {
            name: 'Outbound webhook',
            enabled: true,
            position: 0,
            level: 'outbound-webhook',
            sourcePlugin: null,
            // A pattern that matches no work scope: this row is notification storage, never a job setting.
            pattern: '__outbound_webhook__',
            overrides: { config: state.config, deliveries: state.deliveries.slice(0, 50) } as Record<string, unknown>,
            updatedBy: actorLabel(),
        };
        if (state.rowId) await this.scoped.update(state.rowId, values);
        else await this.scoped.create(values);
    }

    @Implement(codeHostContract.outboundWebhook)
    outboundWebhook() {
        return implement(codeHostContract.outboundWebhook).handler(async () => {
            const state = await this.outboundState();
            return {
                config: state.config ? { url: state.config.url, template: state.config.template, events: state.config.events, signed: Boolean(state.config.secret) } : null,
                deliveries: state.deliveries,
            };
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.saveOutboundWebhook)
    saveOutboundWebhook() {
        return implement(codeHostContract.saveOutboundWebhook).handler(async ({ input }) => {
            // A webhook URL is an outbound request the server makes: never let it point inside the network.
            if (!isPublicUrl(input.url)) throw new BadRequestException('The webhook URL must be a public https address');
            const state = await this.outboundState();
            state.config = {
                url: input.url,
                template: input.template,
                events: [...new Set(input.events)],
                secret: input.secret !== undefined ? input.secret.trim() || null : (state.config?.secret ?? null),
            };
            await this.saveOutboundState(state);
            return { ok: true, message: null };
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.testOutboundWebhook)
    testOutboundWebhook() {
        return implement(codeHostContract.testOutboundWebhook).handler(async ({ input }) => {
            const state = await this.outboundState();
            if (!state.config) throw new BadRequestException('Save the outbound webhook first');
            if (!state.config.events.includes(input.event)) throw new BadRequestException(`The webhook is not configured for ${input.event}`);
            const record = await deliverOutboundWebhook(state.config, input.event);
            state.deliveries = [record, ...state.deliveries].slice(0, 50);
            await this.saveOutboundState(state);
            return { ok: record.ok, attempts: record.attempts, status: record.status, message: record.error };
        });
    }

    @Implement(codeHostContract.deliveries)
    deliveriesList() {
        return implement(codeHostContract.deliveries).handler(async ({ input }) => {
            const rows = await this.deliveries.recent({ sourcePlugin: input.platform, limit: input.limit, ...(input.outcome ? { outcome: input.outcome } : {}) });
            return {
                deliveries: rows.map((row) => ({
                    deliveryId: row.deliveryId,
                    sourcePlugin: row.sourcePlugin,
                    event: row.event,
                    action: row.action,
                    repositoryFullName: row.repositoryFullName,
                    outcome: (row.outcome ?? null) as 'created' | 'ignored' | 'rejected' | 'refreshed' | 'answered' | null,
                    reason: row.reason,
                    jobId: row.jobId,
                    receivedAt: row.receivedAt.toISOString(),
                })),
            };
        });
    }

    @Implement(codeHostContract.replayDelivery)
    replayDelivery() {
        return implement(codeHostContract.replayDelivery).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.operations?.replayWebhookDelivery) throw new BadRequestException(`${plugin.manifest.name} cannot replay deliveries`);
            try {
                const replay = await plugin.operations.replayWebhookDelivery(ctx, input.deliveryId);
                return { ok: true, message: null, event: replay.event, action: replay.action, payloadSummary: replay.payloadSummary, events: replay.events };
            } catch (error) {
                if (error instanceof BadRequestException) throw error;
                return { ok: false, message: error instanceof Error ? error.message : String(error), event: null, action: null, payloadSummary: null, events: [] };
            }
        });
    }
}

