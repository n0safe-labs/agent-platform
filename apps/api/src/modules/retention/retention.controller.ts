import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { retentionContract } from '@agent-platform/api-contracts/modules/retention';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { RetentionService } from './retention.service';

/** Retention policies are readable by any member; changing them or running a cleanup is an administrator action. */
@Controller()
export class RetentionController {
    constructor(private readonly retention: RetentionService) {}

    @Implement(retentionContract.overview)
    overview() {
        return implement(retentionContract.overview).handler(async () => await this.retention.overview());
    }

    @RequireRole('admin')
    @Implement(retentionContract.setPolicy)
    setPolicy() {
        return implement(retentionContract.setPolicy).handler(async ({ input }) => ({
            policy: await this.retention.setPolicy(input.kind, input.days, input.minKeep, actorLabel()),
        }));
    }

    @RequireRole('admin')
    @Implement(retentionContract.cleanup)
    cleanup() {
        return implement(retentionContract.cleanup).handler(async ({ input }) => ({
            result: await this.retention.cleanup(input, actorLabel()),
        }));
    }
}
