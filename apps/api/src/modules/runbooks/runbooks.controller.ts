import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { runbooksContract } from '@agent-platform/api-contracts/modules/runbooks';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { RunbooksService } from './runbooks.service';

/** Any member reads and runs a runbook; administrators write or remove one. A run always needs confirmation. */
@Controller()
export class RunbooksController {
    constructor(private readonly runbooks: RunbooksService) {}

    @Implement(runbooksContract.list)
    list() {
        return implement(runbooksContract.list).handler(async ({ input }) => await this.runbooks.list(input.scope));
    }

    @Implement(runbooksContract.get)
    get() {
        return implement(runbooksContract.get).handler(async ({ input }) => ({ runbook: await this.runbooks.get(input.key, input.scope) }));
    }

    @RequireRole('admin')
    @Implement(runbooksContract.save)
    save() {
        return implement(runbooksContract.save).handler(async ({ input }) => ({ runbook: await this.runbooks.save(input, actorLabel()) }));
    }

    @RequireRole('admin')
    @Implement(runbooksContract.remove)
    remove() {
        return implement(runbooksContract.remove).handler(async ({ input }) => ({ removed: await this.runbooks.remove(input.key, input.scope) }));
    }

    @Implement(runbooksContract.run)
    run() {
        return implement(runbooksContract.run).handler(async ({ input }) => await this.runbooks.run(input, actorLabel()));
    }
}
