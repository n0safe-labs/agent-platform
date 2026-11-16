import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { costsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { CostsService } from './costs.service';

/** Any member reads costs; only administrators change budgets (prices stay in Settings). */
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

    @Implement(costsContract.allocation)
    allocation() {
        return implement(costsContract.allocation).handler(async ({ input }) => await this.costs.allocation(input.period));
    }

    @Implement(costsContract.budgets)
    budgets() {
        return implement(costsContract.budgets).handler(async ({ input }) => await this.costs.budgets(input.scope));
    }

    @RequireRole('admin')
    @Implement(costsContract.setBudget)
    setBudget() {
        return implement(costsContract.setBudget).handler(async ({ input }) => await this.costs.setBudget(input));
    }

    @RequireRole('admin')
    @Implement(costsContract.resetBudget)
    resetBudget() {
        return implement(costsContract.resetBudget).handler(async ({ input }) => await this.costs.resetBudget(input.scope));
    }

    @Implement(costsContract.alerts)
    alerts() {
        return implement(costsContract.alerts).handler(async ({ input }) => await this.costs.alerts(input.limit, input.scope));
    }
}
