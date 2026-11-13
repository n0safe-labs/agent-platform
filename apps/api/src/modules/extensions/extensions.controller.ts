import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { extensionsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { ExtensionsService } from './extensions.service';
import { UsageService } from './usage.service';

/** Extensions, what they may do and who may use their tools. Members can look; only administrators change anything. */
@Controller()
export class ExtensionsController {
    constructor(
        private readonly extensions: ExtensionsService,
        private readonly usage: UsageService,
    ) {}

    @Implement(extensionsContract.overview)
    overview() {
        return implement(extensionsContract.overview).handler(async () => ({ extensions: await this.extensions.overview() }));
    }

    @RequireRole('admin')
    @Implement(extensionsContract.grant)
    grant() {
        return implement(extensionsContract.grant).handler(async ({ input }) => ({ extension: await this.extensions.grant(input.id, input.permissions, actorLabel()) }));
    }

    @RequireRole('admin')
    @Implement(extensionsContract.setAccess)
    setAccess() {
        return implement(extensionsContract.setAccess).handler(async ({ input }) => ({
            extension: await this.extensions.setAccess(input.id, { roles: input.roles, projects: input.projects, allProjects: input.allProjects, disabledTools: input.disabledTools }, actorLabel()),
        }));
    }

    @Implement(extensionsContract.panels)
    panels() {
        return implement(extensionsContract.panels).handler(async () => ({ panels: await this.extensions.panels() }));
    }

    @Implement(extensionsContract.usage)
    usageOverview() {
        return implement(extensionsContract.usage).handler(async () => await this.usage.usage());
    }
}
