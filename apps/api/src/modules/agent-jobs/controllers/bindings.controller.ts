import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { bindingsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import type { AgentBinding } from '../repositories/agent-bindings.repository';
import { BindingService } from '../services/binding.service';

const view = (row: AgentBinding) => ({
    id: row.id,
    sourcePlugin: row.sourcePlugin,
    sourceScope: row.sourceScope,
    codePlugin: row.codePlugin,
    codeRepository: row.codeRepository,
    baseBranch: row.baseBranch,
    enabled: row.enabled,
    updatedAt: row.updatedAt.toISOString(),
});

/** Chains a work scope (a Jira project, a GitHub repository) to the code repository it is applied against. */
@Controller()
export class BindingsController {
    constructor(
        private readonly bindings: BindingService,
        private readonly events: PlatformEventsService,
    ) {}

    @Implement(bindingsContract.list)
    list() {
        return implement(bindingsContract.list).handler(async () => ({ bindings: (await this.bindings.list()).map(view) }));
    }

    @RequireRole('admin')
    @Implement(bindingsContract.save)
    save() {
        return implement(bindingsContract.save).handler(async ({ input }) => {
            const row = await this.bindings.save(input, actorLabel());
            this.events.emit('policies', `binding:${row.sourcePlugin}:${row.sourceScope}`);
            return { binding: view(row) };
        });
    }

    @RequireRole('admin')
    @Implement(bindingsContract.remove)
    remove() {
        return implement(bindingsContract.remove).handler(async ({ input }) => {
            const removed = await this.bindings.remove(input.id);
            if (removed) this.events.emit('policies', `binding:${input.id}`);
            return { removed };
        });
    }
}
