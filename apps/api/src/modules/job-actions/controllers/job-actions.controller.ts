import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { jobActionsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { JobActionsService } from '../job-actions.service';

/**
 * Job Actions API (FEATURE).
 *
 * What a person does with a finished job. Writing a page into knowledge is an administrator action (as it is
 * everywhere else); starting a job is a normal member write, and viewers are already stopped by the global guard.
 */
@Controller()
export class JobActionsController {
    constructor(private readonly actions: JobActionsService) {}

    @RequireRole('admin')
    @Implement(jobActionsContract.saveReport)
    saveReport() {
        return implement(jobActionsContract.saveReport).handler(async ({ input }) => await this.actions.saveReport(input.jobId, input.title));
    }

    @Implement(jobActionsContract.investigateFailure)
    investigateFailure() {
        return implement(jobActionsContract.investigateFailure).handler(async ({ input }) => await this.actions.investigateFailure(input.jobId, actorLabel()));
    }
}
