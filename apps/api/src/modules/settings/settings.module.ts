import { Module } from '@nestjs/common';
import { McpModule } from '@/modules/mcp/mcp.module';
import { AgentCoordinationRepository } from '@/modules/agent-jobs/repositories/agent-coordination.repository';
import { SettingsController } from './settings.controller';
import { SettingsRepository } from './settings.repository';
import { SettingsService } from './settings.service';

/**
 * Settings (CORE-ish): the central registry and store for platform-wide behaviour. Import this module to read effective values with
 * `SettingsService.getValue(key, scope?)`. The orchestrator mode keeps living in its own table (read through the same
 * coordination repository), so nothing is duplicated.
 */
@Module({
    imports: [McpModule],
    controllers: [SettingsController],
    providers: [SettingsRepository, AgentCoordinationRepository, SettingsService],
    exports: [SettingsService],
})
export class SettingsModule {}
