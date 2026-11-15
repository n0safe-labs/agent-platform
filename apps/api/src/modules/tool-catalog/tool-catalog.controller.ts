import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { toolCatalogContract } from '@agent-platform/api-contracts';
import { ToolCatalogService } from './tool-catalog.service';

/** Read-only: these are the tools a job can be offered, not a way to run them. */
@Controller()
export class ToolCatalogController {
    constructor(private readonly catalog: ToolCatalogService) {}

    @Implement(toolCatalogContract.list)
    list() {
        return implement(toolCatalogContract.list).handler(async ({ input }) => ({ tools: this.catalog.list(input.role) }));
    }
}
