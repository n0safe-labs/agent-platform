import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { playbooksContract, type PlaybookView } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import type { AgentPlaybookRow } from '@/config/drizzle/schema';
import { PlaybooksService } from './playbooks.service';

export function playbookView(row: AgentPlaybookRow): PlaybookView {
    return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        category: row.category,
        icon: row.icon,
        mode: row.mode === 'test' || row.mode === 'review' ? row.mode : 'investigate',
        instruction: row.instruction,
        variables: row.variables,
        targetVariable: row.targetVariable,
        environmentVariable: row.environmentVariable,
        scope: row.scope,
        builtin: row.builtin,
        enabled: row.enabled,
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

/** Any member reads and runs playbooks (viewers are already stopped from writing); administrators write their own. */
@Controller()
export class PlaybooksController {
    constructor(private readonly playbooks: PlaybooksService) {}

    @Implement(playbooksContract.list)
    list() {
        return implement(playbooksContract.list).handler(async ({ input }) => {
            const rows = input.scope === undefined ? await this.playbooks.all() : await this.playbooks.list(input.scope);
            return { playbooks: rows.filter((row) => !input.category || row.category.toLowerCase() === input.category.toLowerCase()).map(playbookView) };
        });
    }

    @Implement(playbooksContract.get)
    get() {
        return implement(playbooksContract.get).handler(async ({ input }) => ({ playbook: playbookView(await this.playbooks.get(input.id)) }));
    }

    @RequireRole('admin')
    @Implement(playbooksContract.create)
    create() {
        return implement(playbooksContract.create).handler(async ({ input }) => ({ playbook: playbookView(await this.playbooks.create(input)) }));
    }

    @RequireRole('admin')
    @Implement(playbooksContract.update)
    update() {
        return implement(playbooksContract.update).handler(async ({ input }) => ({ playbook: playbookView(await this.playbooks.update(input.id, input.patch)) }));
    }

    @RequireRole('admin')
    @Implement(playbooksContract.remove)
    remove() {
        return implement(playbooksContract.remove).handler(async ({ input }) => {
            await this.playbooks.remove(input.id);
            return { ok: true };
        });
    }

    @RequireRole('admin')
    @Implement(playbooksContract.duplicate)
    duplicate() {
        return implement(playbooksContract.duplicate).handler(async ({ input }) => ({ playbook: playbookView(await this.playbooks.duplicate(input.id)) }));
    }

    @Implement(playbooksContract.preview)
    preview() {
        return implement(playbooksContract.preview).handler(async ({ input }) => await this.playbooks.render(input.id, input.variables));
    }

    @Implement(playbooksContract.run)
    run() {
        return implement(playbooksContract.run).handler(async ({ input }) => await this.playbooks.run({ playbookId: input.id, variables: input.variables, actor: actorLabel() }));
    }
}
