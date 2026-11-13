import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { settingsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { SettingsService } from './settings.service';

/** Platform settings. Any member reads; only administrators change. */
@Controller()
export class SettingsController {
    constructor(private readonly settings: SettingsService) {}

    @Implement(settingsContract.overview)
    overview() {
        return implement(settingsContract.overview).handler(async ({ input }) => await this.settings.overview(input.scope || 'global'));
    }

    @RequireRole('admin')
    @Implement(settingsContract.set)
    set() {
        return implement(settingsContract.set).handler(async ({ input }) => ({ setting: await this.settings.set(input.key, input.scope, input.value) }));
    }

    @RequireRole('admin')
    @Implement(settingsContract.reset)
    reset() {
        return implement(settingsContract.reset).handler(async ({ input }) => ({ setting: await this.settings.reset(input.key, input.scope) }));
    }

    @Implement(settingsContract.audit)
    audit() {
        return implement(settingsContract.audit).handler(async ({ input }) => ({ entries: await this.settings.audit(input.limit) }));
    }
}
