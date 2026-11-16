import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { platformExportContract } from '@agent-platform/api-contracts/modules/platform-export';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { PlatformExportService } from './platform-export.service';

/** Export and import preview are readable by any member; applying an import is an administrator action. */
@Controller()
export class PlatformExportController {
    constructor(private readonly platformExport: PlatformExportService) {}

    @Implement(platformExportContract.document)
    document() {
        return implement(platformExportContract.document).handler(async () => ({ document: await this.platformExport.document() }));
    }

    @Implement(platformExportContract.preview)
    preview() {
        return implement(platformExportContract.preview).handler(async ({ input }) => ({ plan: await this.platformExport.preview(input.document) }));
    }

    @RequireRole('admin')
    @Implement(platformExportContract.apply)
    apply() {
        return implement(platformExportContract.apply).handler(async ({ input }) => await this.platformExport.apply(input.document, actorLabel()));
    }
}
