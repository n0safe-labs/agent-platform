import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { pluginsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { ExtensionInstallService } from './extension-install.service';

/** Descriptor-based extension install: preview first, install only the previewed descriptor, administrators only. */
@Controller()
export class ExtensionInstallController {
    constructor(private readonly installs: ExtensionInstallService) {}

    @RequireRole('admin')
    @Implement(pluginsContract.previewExtension)
    preview() {
        return implement(pluginsContract.previewExtension).handler(async ({ input }) => await this.installs.preview(input.url));
    }

    @RequireRole('admin')
    @Implement(pluginsContract.installExtension)
    install() {
        return implement(pluginsContract.installExtension).handler(async ({ input }) => ({ extension: await this.installs.install(input.token, actorLabel()) }));
    }
}
