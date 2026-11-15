import { Module } from '@nestjs/common';
import { ToolCatalogController } from './tool-catalog.controller';
import { ToolCatalogService } from './tool-catalog.service';

/** Tool catalogue (FEATURE): what a job can be offered and which roles get it. Reads the toolset in memory; no database. */
@Module({
    controllers: [ToolCatalogController],
    providers: [ToolCatalogService],
    exports: [ToolCatalogService],
})
export class ToolCatalogModule {}
