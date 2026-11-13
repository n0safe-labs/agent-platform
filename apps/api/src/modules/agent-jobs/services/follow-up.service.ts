import { Injectable, Logger, Optional } from '@nestjs/common';
import type { NoticeType } from '@agent-platform/plugin-sdk';
import { NoticeService } from '@/core/plugins/notice.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import { FOLLOW_UPS, type FollowUp } from '../policy/policy';
import { renderChildren, renderRefusal, renderStatus, type StatusInput } from './follow-up';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { PlatformLinksService } from './platform-links.service';
import { WorkGateways } from './repository-gateway';
import { ExtensionEventsService } from '@/modules/extensions/extension-events.service';

export const jobMarker = (jobId: string) => `<!-- agent-platform:job:${jobId} -->`;
const refusalMarker = (source: string, scope: string, number: number) => `<!-- agent-platform:refused:${source}:${scope}#${number} -->`;

/** Where a conversation happens: one work item on one platform. */
export interface WorkLocation {
    source: string;
    scope: string;
    number: number;
    /** Issue or pull/merge request: hosts that number them separately need it. */
    kind?: 'issue' | 'pull_request';
}

/**
 * The bot's voice on the issue or PR: a reaction on the request, and ONE status comment per job that is edited as the
 * job moves along. How much it says is the policy's `followUp` level (off | status | detailed), frozen on the job when it
 * was created. Never throws: a failed comment must not fail the job.
 */
@Injectable()
export class FollowUpService {
    private readonly logger = new Logger(FollowUpService.name);

    constructor(
        private readonly registry: PluginRegistry,
        private readonly work: WorkGateways,
        @Optional() private readonly notices?: NoticeService,
        @Optional() private readonly jobsRepository?: AgentJobsRepository,
        @Optional() private readonly links?: PlatformLinksService,
        @Optional() private readonly extensionEvents?: ExtensionEventsService,
    ) {}

    /**
     * The parent's thread follows its sub-tasks: one comment, a line per child, edited as they move. A child on another
     * platform is only listed when a `notify` link allows it (its ticket may be private, the parent's thread public).
     */
    async childrenReport(parentId: string | null | undefined): Promise<void> {
        if (!parentId || !this.jobsRepository) return;
        const parent = await this.jobsRepository.findById(parentId).catch(() => null);
        if (!parent || this.levelOf(parent) === 'off') return;
        await this.safely('children', parent, async () => {
            const children = await this.jobsRepository!.listChildren(parent.id);
            const subject = { sourcePlugin: parent.sourcePlugin, scope: parent.sourceScope ?? parent.repositoryFullName, role: parent.role, kind: parent.targetType };
            const { botName, web } = await this.identity(parent.sourcePlugin);
            const lines = [];
            for (const child of children) {
                const childScope = child.sourceScope ?? child.repositoryFullName;
                const visible = child.sourcePlugin === parent.sourcePlugin || Boolean(await this.links?.allows(subject, 'notify', { platform: child.sourcePlugin, scope: childScope }));
                if (!visible) continue;
                lines.push({
                    ref: this.work.for(child.sourcePlugin).formatRef(childScope, child.issueNumber),
                    title: child.issueTitle,
                    state: child.state,
                    pullRequestUrl: child.pullRequestUrl,
                    jobUrl: web ? `${web}/jobs/${child.id}` : null,
                });
            }
            if (!lines.length) return;
            const at = this.locationOf(parent);
            await this.work.for(at.source).upsertComment(at.scope, at.number, `${jobMarker(parent.id)}<!-- children -->`, renderChildren({ botName, children: lines }), undefined, at.kind);
        });
    }


    levelOf(job: Pick<AgentJob, 'policySnapshot'>): FollowUp {
        const value = job.policySnapshot?.followUp;
        return typeof value === 'string' && (FOLLOW_UPS as readonly string[]).includes(value) ? (value as FollowUp) : 'status';
    }

    /** The bot as the item's own platform sees it (its name, and the dashboard it links to). */
    private async identity(source: string): Promise<{ botName: string; web: string | null }> {
        try {
            const { plugin, ctx } = await this.registry.platform(source);
            const bot = await plugin.getBot(ctx);
            return { botName: bot?.name ?? 'The bot', web: ctx.urls.web };
        } catch {
            return { botName: 'The bot', web: null };
        }
    }

    private locationOf(job: AgentJob): WorkLocation {
        return { source: job.sourcePlugin, scope: job.sourceScope ?? job.repositoryFullName, number: job.issueNumber, kind: job.targetType as WorkLocation['kind'] };
    }

    /** Tell the notifier plugins (chat, webhooks...). Independent of the comment level: people who are not on the thread still want to know. */
    private async announce(
        type: NoticeType,
        subject: WorkLocation & { jobId?: string; role?: string; provider?: string | null; model?: string | null },
        extra: { summary?: string | null; pullRequestUrl?: string | null; failure?: string | null; reason?: string | null } = {},
    ): Promise<void> {
        // Extensions with the `events` permission hear about the job too (refusals have no job: nothing to report).
        if (this.extensionEvents && subject.jobId && type !== 'job.refused') {
            this.extensionEvents.emit({ type, at: new Date().toISOString(), jobId: subject.jobId, project: `${subject.source}:${subject.scope}`, repository: subject.scope, role: subject.role ?? '', summary: extra.summary ?? extra.failure ?? null });
        }
        if (!this.notices) return;
        const { botName, web } = await this.identity(subject.source);
        const gateway = this.work.for(subject.source);
        const where = gateway.formatRef(subject.scope, subject.number);
        const titles: Record<NoticeType, string> = {
            'job.queued': `${botName} picked up ${where}`,
            'job.running': `${botName} is working on ${where}`,
            'job.succeeded': extra.pullRequestUrl ? `${botName} finished ${where} and opened a draft pull request` : `${botName} finished ${where}`,
            'job.failed': `${botName} could not finish ${where}`,
            'job.cancelled': `The job on ${where} was cancelled`,
            'job.refused': `${botName} was asked to take ${where} but the policy said no`,
        };
        this.notices.publish({
            type,
            at: new Date().toISOString(),
            title: titles[type],
            source: subject.source,
            repository: subject.scope,
            number: subject.number,
            jobId: subject.jobId,
            role: subject.role,
            provider: subject.provider ?? null,
            model: subject.model ?? null,
            url: web && subject.jobId ? `${web}/jobs/${subject.jobId}` : null,
            pullRequestUrl: extra.pullRequestUrl ?? null,
            summary: extra.summary ? extra.summary.slice(0, 3000) : null,
            failure: extra.failure ?? null,
            reason: extra.reason ?? null,
        });
    }

    private jobSubject(job: AgentJob) {
        return { ...this.locationOf(job), jobId: job.id, role: job.role, provider: job.agentProvider, model: job.agentModel };
    }

    private async safely(label: string, job: { id: string }, action: () => Promise<unknown>): Promise<void> {
        // A review of a release or a list of commits belongs to no ticket: there is nowhere to comment (notifiers still hear about it).
        if (label !== 'notify' && (job as { issueNumber?: number }).issueNumber !== undefined && (job as { issueNumber?: number }).issueNumber! <= 0) return;
        try {
            await action();
        } catch (error) {
            this.logger.warn(`Follow-up (${label}) for job ${job.id} failed: ${sanitizeError(error)}`);
        }
    }

    private async post(job: AgentJob, extra: Partial<StatusInput> & Pick<StatusInput, 'state'>): Promise<void> {
        if (job.issueNumber <= 0) return;
        let level = this.levelOf(job);
        // A review or triage IS its comment: silencing follow-up must not hide the deliverable.
        if (level === 'off' && extra.state === 'succeeded' && job.role !== 'issue_solver') level = 'status';
        if (level === 'off') return;
        const { botName, web } = await this.identity(job.sourcePlugin);
        const body = renderStatus({
            role: job.role,
            botName,
            jobId: job.id,
            level,
            dashboardUrl: web ? `${web}/jobs/${job.id}` : null,
            provider: job.agentProvider,
            model: job.agentModel,
            ...extra,
        });
        const at = this.locationOf(job);
        if (body) await this.work.for(at.source).upsertComment(at.scope, at.number, jobMarker(job.id), body, undefined, at.kind);
    }

    /**
     * A comment the agent itself chose to write while it worked (a plan, a finding, a hand-off). Posted next to the status
     * comment, never instead of it; the same key edits the earlier one. Muted when the project muted follow-ups.
     */
    async agentComment(job: AgentJob, comment: { key: string; kind: string; title: string; body: string }): Promise<boolean> {
        if (this.levelOf(job) === 'off') return false;
        let posted = false;
        await this.safely('agent-comment', job, async () => {
            const at = this.locationOf(job);
            const heading = comment.title ? `**${comment.title}**\n\n` : '';
            const marker = `<!-- agent-platform:comment:${job.id}:${comment.key} -->`;
            await this.work.for(at.source).upsertComment(at.scope, at.number, marker, `${heading}${comment.body}`, undefined, at.kind);
            posted = true;
        });
        return posted;
    }

    /** The request was accepted: acknowledge it where it was made, then open the status comment. */
    async queued(job: AgentJob): Promise<void> {
        await this.safely('notify', job, () => this.announce('job.queued', this.jobSubject(job)));
        if (this.levelOf(job) === 'off') return;
        await this.safely('queued', job, async () => {
            const at = this.locationOf(job);
            await this.work.for(at.source).react(at.scope, { issueNumber: at.number, commentId: job.triggerCommentId ?? undefined }, 'eyes', undefined, at.kind);
            await this.post(job, { state: 'queued' });
        });
    }

    async running(job: AgentJob): Promise<void> {
        await this.safely('notify', job, () => this.announce('job.running', this.jobSubject(job)));
        await this.safely('running', job, () => this.post(job, { state: 'running' }));
    }

    async cancelled(job: AgentJob): Promise<void> {
        await this.safely('notify', job, () => this.announce('job.cancelled', this.jobSubject(job)));
        await this.safely('cancelled', job, () => this.post(job, { state: 'cancelled' }));
    }

    /** The agent needs an answer before it can continue: ask in the job's status comment, never failing the job. */
    async needsInput(job: AgentJob, questions: string[], guided = false): Promise<void> {
        if (this.levelOf(job) === 'off') return;
        await this.safely('needs_input', job, async () => {
            const at = this.locationOf(job);
            const { web } = await this.identity(at.source);
            const list = questions.length
                ? questions.map((question, index) => `${index + 1}. ${question}`).join('\n')
                : '_No specific question was recorded._';
            const body = [
                'The agent needs more information before it can continue:',
                '',
                list,
                '',
                guided
                    ? `Answer in the short form on the job page${web ? ` (${web}/jobs/${job.id})` : ''}, or just reply here in your own words.`
                    : `Answer from the job page in the dashboard to continue, or just reply here.${web ? ` ${web}/jobs/${job.id}` : ''}`,
            ].join('\n');
            await this.work.for(at.source).upsertComment(at.scope, at.number, jobMarker(job.id), body, undefined, at.kind);
        });
    }

    /** The agent asked for repositories it was not given: say so where the request came from, an admin decides. */
    async needsAccess(job: AgentJob, requests: Array<{ repository: string; access: string; reason: string }>): Promise<void> {
        if (this.levelOf(job) === 'off') return;
        await this.safely('needs_access', job, async () => {
            const at = this.locationOf(job);
            const { web } = await this.identity(at.source);
            const body = [
                'The agent needs access to more repositories before it can continue:',
                '',
                ...requests.map((r) => `- \`${r.repository}\` (${r.access})${r.reason ? `: ${r.reason}` : ''}`),
                '',
                `An administrator can approve or deny this in the dashboard.${web ? ` ${web}/jobs/${job.id}` : ''}`,
            ].join('\n');
            await this.work.for(at.source).upsertComment(at.scope, at.number, jobMarker(job.id), body, undefined, at.kind);
        });
    }

    /** The agent asked for something that needs a decision (more web, a credential, a tool, an approval): say what, where it asked. */
    async needsCapability(job: AgentJob, lines: string[]): Promise<void> {
        if (this.levelOf(job) === 'off') return;
        await this.safely('needs_capability', job, async () => {
            const at = this.locationOf(job);
            const { web } = await this.identity(at.source);
            const body = ['The agent is waiting for a decision on what it asked for:', '', ...lines.map((line) => `- ${line}`), '', `An administrator can approve or deny this in the dashboard.${web ? ` ${web}/requests` : ''}`].join('\n');
            await this.work.for(at.source).upsertComment(at.scope, at.number, jobMarker(job.id), body, undefined, at.kind);
        });
    }

    /** The outcome comment. `strict` lets the caller treat a failed comment as a failed publication (reports are the result). */
    async succeeded(
        job: AgentJob,
        details: { summary?: string | null; pullRequestUrl?: string | null; note?: string | null },
        options: { strict?: boolean; /** The deliverable was published elsewhere (a review): tell notifiers, do not comment. */ comment?: boolean } = {},
    ): Promise<void> {
        await this.safely('notify', job, () => this.announce('job.succeeded', this.jobSubject(job), details));
        if (options.comment === false) return;
        if (options.strict) return await this.post(job, { state: 'succeeded', ...details });
        await this.safely('succeeded', job, () => this.post(job, { state: 'succeeded', ...details }));
    }

    async failed(job: AgentJob, message: string): Promise<void> {
        await this.safely('notify', job, () => this.announce('job.failed', this.jobSubject(job), { failure: sanitizeError(message).slice(0, 500) }));
        await this.safely('failed', job, async () => {
            await this.post(job, { state: 'failed', failure: sanitizeError(message) });
            if (this.levelOf(job) !== 'off') {
                const at = this.locationOf(job);
                await this.work.for(at.source).react(at.scope, { issueNumber: at.number, commentId: job.triggerCommentId ?? undefined }, 'confused', undefined, at.kind);
            }
        });
    }

    /** A person asked and the policy said no: tell them why (once per item, edited), unless follow-up is off. */
    async refused(work: WorkLocation & { commentId?: number }, reason: string, level: FollowUp): Promise<void> {
        const key = { id: `${work.source}:${work.scope}#${work.number}` };
        await this.safely('notify', key, () => this.announce('job.refused', work, { reason }));
        if (level === 'off') return;
        await this.safely('refused', key, async () => {
            const gateway = this.work.for(work.source);
            await gateway.react(work.scope, { issueNumber: work.number, commentId: work.commentId }, 'confused', undefined, work.kind);
            const { botName } = await this.identity(work.source);
            await gateway.upsertComment(work.scope, work.number, refusalMarker(work.source, work.scope, work.number), renderRefusal({ botName, reason }), undefined, work.kind);
        });
    }
}
