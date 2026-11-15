import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { schedulesContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { SchedulesService } from './schedules.service';

/** Schedules: every member can look, administrators create, change, run and delete. */
@Controller()
export class SchedulesController {
    constructor(private readonly schedules: SchedulesService) {}

    @Implement(schedulesContract.list)
    list() {
        return implement(schedulesContract.list).handler(async () => ({ schedules: await this.schedules.list() }));
    }

    @RequireRole('admin')
    @Implement(schedulesContract.create)
    create() {
        return implement(schedulesContract.create).handler(async ({ input }) => ({ schedule: await this.schedules.create(input, actorLabel()) }));
    }

    @RequireRole('admin')
    @Implement(schedulesContract.duplicate)
    duplicate() {
        return implement(schedulesContract.duplicate).handler(async ({ input }) => ({ schedule: await this.schedules.duplicate(input.id, actorLabel()) }));
    }

    @RequireRole('admin')
    @Implement(schedulesContract.update)
    update() {
        return implement(schedulesContract.update).handler(async ({ input }) => {
            const { id, ...patch } = input;
            return { schedule: await this.schedules.update(id, patch) };
        });
    }

    @RequireRole('admin')
    @Implement(schedulesContract.remove)
    remove() {
        return implement(schedulesContract.remove).handler(async ({ input }) => ({ removed: await this.schedules.remove(input.id) }));
    }

    @RequireRole('admin')
    @Implement(schedulesContract.runNow)
    runNow() {
        return implement(schedulesContract.runNow).handler(async ({ input }) => await this.schedules.runNow(input.id));
    }

    @Implement(schedulesContract.runs)
    runs() {
        return implement(schedulesContract.runs).handler(async ({ input }) => ({ runs: await this.schedules.runs(input.scheduleId, input.limit) }));
    }

    @Implement(schedulesContract.preview)
    preview() {
        return implement(schedulesContract.preview).handler(async ({ input }) => this.schedules.preview(input.cron, input.timezone));
    }
}
