import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { costsContract } from '@agent-platform/api-contracts';
import { CostsService } from './costs.service';

/** Any member reads costs; nothing here writes (budgets and prices are settings). */
@Controller()
export class CostsController {
    constructor(private readonly costs: CostsService) {}

    @Implement(costsContract.overview)
    overview() {
        return implement(costsContract.overview).handler(async ({ input }) => await this.costs.overview(input.period));
    }

    @Implement(costsContract.job)
    job() {
        return implement(costsContract.job).handler(async ({ input }) => await this.costs.forJob(input.jobId));
    }
}
