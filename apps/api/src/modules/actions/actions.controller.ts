import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { actionsContract } from '@agent-platform/api-contracts/modules/actions';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { ActionsService } from './actions.service';

/**
 * Actions (FEATURE): the contextual registry a project shows, the health snapshot beside it, the one-click runs, and the
 * monthly learning schedule. Reads are open to members; running and scheduling are writes.
 */
@Controller()
export class ActionsController {
    constructor(private readonly actions: ActionsService) {}

    @Implement(actionsContract.list)
    list() {
        return implement(actionsContract.list).handler(async ({ input }) => await this.actions.list(input));
    }

    @RequireRole('admin')
    @Implement(actionsContract.run)
    run() {
        return implement(actionsContract.run).handler(async ({ input }) => await this.actions.run(input, actorLabel()));
    }

    @Implement(actionsContract.health)
    health() {
        return implement(actionsContract.health).handler(async ({ input }) => await this.actions.health(input.project));
    }

    @RequireRole('admin')
    @Implement(actionsContract.monthlySchedule)
    monthlySchedule() {
        return implement(actionsContract.monthlySchedule).handler(async ({ input }) => await this.actions.monthlySchedule(input, actorLabel()));
    }
}
