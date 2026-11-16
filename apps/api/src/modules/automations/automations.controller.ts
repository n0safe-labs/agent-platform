import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { automationsContract } from '@agent-platform/api-contracts/modules/automations';
import { RequireRole } from '@/core/auth/decorators';
import { AutomationsService } from './automations.service';

/** Automations: members look, administrators create, change, delete and dry-run. */
@Controller()
export class AutomationsController {
    constructor(private readonly automations: AutomationsService) {}

    @Implement(automationsContract.list)
    list() {
        return implement(automationsContract.list).handler(async () => ({ automations: await this.automations.list() }));
    }

    @Implement(automationsContract.get)
    get() {
        return implement(automationsContract.get).handler(async ({ input }) => ({ automation: await this.automations.get(input.id) }));
    }

    @RequireRole('admin')
    @Implement(automationsContract.create)
    create() {
        return implement(automationsContract.create).handler(async ({ input }) => ({ automation: await this.automations.create(input) }));
    }

    @RequireRole('admin')
    @Implement(automationsContract.update)
    update() {
        return implement(automationsContract.update).handler(async ({ input }) => {
            const { id, ...patch } = input;
            return { automation: await this.automations.update(id, patch) };
        });
    }

    @RequireRole('admin')
    @Implement(automationsContract.remove)
    remove() {
        return implement(automationsContract.remove).handler(async ({ input }) => ({ removed: await this.automations.remove(input.id) }));
    }

    @RequireRole('admin')
    @Implement(automationsContract.dryRun)
    dryRun() {
        return implement(automationsContract.dryRun).handler(async ({ input }) => await this.automations.dryRun(input.id, input.event));
    }

    @Implement(automationsContract.runs)
    runs() {
        return implement(automationsContract.runs).handler(async ({ input }) => ({ runs: await this.automations.runs(input.automationId, input.limit) }));
    }
}
