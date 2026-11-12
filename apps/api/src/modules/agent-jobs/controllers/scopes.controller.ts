import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { scopesContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import type { AgentScopedSettingRow } from '@/config/drizzle/schema';
import { ScopedSettingsService } from '../services/scoped-settings.service';
import { cleanOverrides, resolveSettings, subjectOf } from '../utils/scoped-settings';

const view = (row: AgentScopedSettingRow) => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    position: row.position,
    dimension: row.level,
    sourcePlugin: row.sourcePlugin,
    pattern: row.pattern,
    overrides: cleanOverrides(row.overrides),
    updatedAt: row.updatedAt.toISOString(),
});

/** Scoped settings. Members can read them; only administrators change them. */
@Controller()
export class ScopesController {
    constructor(private readonly scopes: ScopedSettingsService) {}

    @Implement(scopesContract.list)
    list() {
        return implement(scopesContract.list).handler(async () => ({ scopes: (await this.scopes.listRows()).map(view) }));
    }

    @RequireRole('admin')
    @Implement(scopesContract.create)
    create() {
        return implement(scopesContract.create).handler(async ({ input }) => ({ scope: view(await this.scopes.create(input, actorLabel())) }));
    }

    @RequireRole('admin')
    @Implement(scopesContract.update)
    update() {
        return implement(scopesContract.update).handler(async ({ input }) => {
            const { id, ...rest } = input;
            return { scope: view(await this.scopes.update(id, rest, actorLabel())) };
        });
    }

    @RequireRole('admin')
    @Implement(scopesContract.remove)
    remove() {
        return implement(scopesContract.remove).handler(async ({ input }) => ({ removed: await this.scopes.remove(input.id) }));
    }

    @Implement(scopesContract.dimensions)
    dimensions() {
        return implement(scopesContract.dimensions).handler(async () => await this.scopes.dimensions());
    }

    @Implement(scopesContract.values)
    values() {
        return implement(scopesContract.values).handler(async ({ input }) => ({ values: await this.scopes.valuesFor(input) }));
    }

    @Implement(scopesContract.preview)
    preview() {
        return implement(scopesContract.preview).handler(async ({ input }) => {
            const rules = (await this.scopes.listRows()).map((row) => {
                const shown = view(row);
                return { id: shown.id, name: shown.name, enabled: shown.enabled, position: shown.position, dimension: shown.dimension, sourcePlugin: shown.sourcePlugin, pattern: shown.pattern, overrides: shown.overrides };
            });
            return resolveSettings(rules, subjectOf({ sourcePlugin: input.sourcePlugin, codePlugin: input.codePlugin, project: input.project, repository: input.repository, context: input.context }));
        });
    }
}
