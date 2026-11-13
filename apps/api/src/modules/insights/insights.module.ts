import { Module } from '@nestjs/common';
import { InsightsController } from './insights.controller';
import { InsightsService } from './insights.service';

/**
 * Repository insight (pull requests, commits, releases, branches, checks) through the code host's plugin. The plugin registry
 * comes from the global plugins module, so there is nothing else to import.
 */
@Module({
    controllers: [InsightsController],
    providers: [InsightsService],
    exports: [InsightsService],
})
export class InsightsModule {}
