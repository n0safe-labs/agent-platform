import { Module } from '@nestjs/common';
import { InsightsController } from './insights.controller';
import { InsightsService } from './insights.service';
import { ActivityService } from './search/activity.service';
import { SearchService } from './search/search.service';
import { QualityTelemetryController } from '@/modules/agent-jobs/telemetry/quality-telemetry.controller';
import { QualityTelemetryService } from '@/modules/agent-jobs/telemetry/quality-telemetry.service';

/**
 * Repository insight (pull requests, commits, releases, branches, checks) through the code host's plugin. The plugin registry
 * comes from the global plugins module, so there is nothing else to import. Fleet quality reads live here too: they are
 * read-only aggregates over jobs the platform already recorded.
 */
@Module({
    controllers: [InsightsController, QualityTelemetryController],
    providers: [InsightsService, SearchService, ActivityService, QualityTelemetryService],
    exports: [InsightsService],
})
export class InsightsModule {}
