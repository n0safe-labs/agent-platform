import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { reviewsContract } from '@agent-platform/api-contracts';
import { actorLabel } from '@/core/auth/principal';
import { AgentEnvironmentsRepository } from '../repositories/agent-environments.repository';
import { describeTarget, parseReviewTarget, reviewRequestOf, type ReviewTarget } from '../utils/review-target';
import { ReviewsService } from '../services/reviews.service';
import { testRunView } from './environments.controller';

/** A list does not carry the whole patch or document a job was given: the job page has them. */
const SHOWN_CHARS = 2000;
const forList = (target: ReviewTarget | null): ReviewTarget | null => {
    if (target?.type === 'diff') return { ...target, patch: target.patch.slice(0, SHOWN_CHARS) };
    if (target?.type === 'text') return { ...target, body: target.body.slice(0, SHOWN_CHARS) };
    return target;
};

/** Starting reviews, test runs and investigations of anything, and listing them. */
@Controller()
export class ReviewsController {
    constructor(
        private readonly reviews: ReviewsService,
        private readonly environments: AgentEnvironmentsRepository,
    ) {}

    @Implement(reviewsContract.create)
    create() {
        return implement(reviewsContract.create).handler(async ({ input }) => {
            // `test: true` is what older clients send for a test run.
            const mode = input.test === true && input.mode === 'review' ? 'test' : input.mode;
            const { job, created } = await this.reviews.request(
                {
                    platform: input.platform,
                    scope: input.scope,
                    repository: input.repository,
                    target: input.target,
                    mode,
                    instruction: input.instruction,
                    environment: input.environment,
                    focus: input.focus,
                    reportTo: input.reportTo,
                },
                actorLabel(),
            );
            return { jobId: job.id, created };
        });
    }

    @Implement(reviewsContract.list)
    list() {
        return implement(reviewsContract.list).handler(async ({ input }) => {
            const [jobs, runs] = await Promise.all([this.reviews.list(input.limit), this.environments.recentRuns(300)]);
            const latestRun = new Map<string, (typeof runs)[number]>();
            for (const run of runs) if (!latestRun.has(run.jobId)) latestRun.set(run.jobId, run);
            return {
                reviews: jobs.map((job) => {
                    const target = parseReviewTarget(job.target);
                    const options = reviewRequestOf(job.target);
                    const run = latestRun.get(job.id) ?? null;
                    return {
                        id: job.id,
                        title: job.issueTitle ?? (target ? describeTarget(target) : `${job.repositoryFullName}#${job.issueNumber}`),
                        role: job.role,
                        state: job.state,
                        repository: job.repositoryFullName,
                        target: forList(target),
                        targetType: job.targetType,
                        environment: options.environment ?? (run?.environmentName || null),
                        createdAt: job.createdAt.toISOString(),
                        finishedAt: job.finishedAt?.toISOString() ?? null,
                        resultSummary: job.resultSummary,
                        requestedBy: job.ownerId ?? job.triggerActor ?? null,
                        testRun: run ? testRunView(run) : null,
                    };
                }),
            };
        });
    }
}
