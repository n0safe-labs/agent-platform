import { BadRequestException, Injectable } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { KnowledgeService } from '@/modules/knowledge/knowledge.service';
import type { AgentJob } from '@/modules/agent-jobs/repositories/agent-jobs.repository';
import { AgentJobsService } from '@/modules/agent-jobs/services/agent-jobs.service';

/** What a person does with a finished job: keep its result as a project note, or hand its failure to an investigator. */
@Injectable()
export class JobActionsService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly knowledge: KnowledgeService,
        private readonly env: EnvService,
    ) {}

    /** The project's notes scope, as knowledge sources name it. */
    private scopeOf(job: AgentJob): string {
        return `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;
    }

    private dashUrl(jobId: string): string | null {
        const web = this.env.get('WEB_URL').replace(/\/+$/, '');
        return web ? `${web}/jobs/${jobId}` : null;
    }

    private titleOf(job: AgentJob, wanted?: string): string {
        return (wanted?.trim() || job.issueTitle?.trim() || `Job report — ${job.repositoryFullName}`).slice(0, 120);
    }

    /** Write the report into the project's "Project notes": a new page, or an "Agent note" appended to the same title. */
    async saveReport(jobId: string, title?: string): Promise<{ docId: string; title: string; action: string }> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (job.state !== 'SUCCEEDED') throw new BadRequestException('Only a succeeded job has a report to keep');
        const summary = job.resultSummary?.trim();
        if (!summary) throw new BadRequestException('This job has no result summary to keep');

        const pageTitle = this.titleOf(job, title);
        const source = await this.knowledge.ensureProjectNotes(this.scopeOf(job));
        const url = this.dashUrl(job.id);
        const body = [
            [job.repositoryFullName, job.issueTitle?.trim(), `job ${job.id.slice(0, 8)}`].filter(Boolean).join(' · '),
            url ? `Job: ${url}` : null,
            '',
            summary,
        ]
            .filter((line): line is string => line !== null)
            .join('\n');

        const existing = await this.knowledge.findPage(source, pageTitle);
        const written = await this.knowledge.writePage({
            jobId: job.id,
            source,
            mode: existing ? 'append' : 'create',
            title: pageTitle,
            body,
        });
        if (!written.ok) throw new BadRequestException(written.reason);
        return { docId: written.id, title: written.title, action: written.action };
    }

    /** One investigator per failed job: the idempotency key makes a repeated click return the existing one. */
    async investigateFailure(jobId: string, actor: string): Promise<{ jobId: string; created: boolean }> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (job.state !== 'FAILED') throw new BadRequestException('Only a failed job can be investigated');

        const label = job.failureKind ?? 'unknown';
        const url = this.dashUrl(job.id);
        const prompt = [
            'Investigate why this agent job failed, with evidence, and say what to change.',
            '',
            `Failed job: ${url ?? job.id}`,
            `Repository: ${job.repositoryFullName}`,
            job.issueTitle ? `Task: ${job.issueTitle}` : null,
            `Role: ${job.role}`,
            `Trigger: ${job.trigger}`,
            `State: ${job.state}`,
            `Failure: ${label}${job.failureMessage ? ` — ${job.failureMessage.slice(0, 2000)}` : ''}`,
            `Provider/model: ${[job.agentProvider, job.agentModel].filter(Boolean).join(' · ') || 'unknown'}`,
            job.pullRequestUrl ? `Pull request: ${job.pullRequestUrl}` : null,
            job.branchName ? `Branch on failure: ${job.branchName}` : null,
            '',
            "Read the job's events, logs and the code it touched. Explain the cause, say what to change, and do not modify the repository.",
            "Use `knowledge_write` to leave the durable findings in this project's Project notes.",
        ]
            .filter((line): line is string => line !== null)
            .join('\n');

        const { job: created, created: isNew } = await this.jobs.createJob({
            repositoryFullName: job.repositoryFullName,
            sourcePlugin: job.sourcePlugin,
            sourceScope: job.sourceScope,
            codePlugin: job.codePlugin,
            issueNumber: 0,
            issueTitle: `Investigate failure: ${job.issueTitle ?? `${job.repositoryFullName}#${job.issueNumber}`}`.slice(0, 300),
            prompt,
            ownerId: actor,
            agentProvider: job.agentProvider,
            agentModel: job.agentModel,
            policySnapshot: job.policySnapshot,
            timeoutSeconds: job.timeoutSeconds,
            trigger: 'manual',
            triggerActor: actor,
            role: 'investigator',
            targetType: 'task',
            target: { type: 'task', failedJobId: job.id },
            idempotencyKey: `investigate:${job.id}`,
        });
        return { jobId: created.id, created: isNew };
    }
}
