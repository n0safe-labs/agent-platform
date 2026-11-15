import { Module } from '@nestjs/common';
import { SettingsModule } from '@/modules/settings/settings.module';
import { AgentCoordinationRepository } from '@/modules/agent-jobs/repositories/agent-coordination.repository';
import { CostsController } from './costs.controller';
import { CostsRepository } from './costs.repository';
import { CostsService } from './costs.service';

/**
 * Costs (FEATURE): tokens and cost per job, prices, monthly budgets and their alerts. It reads jobs through the database
 * directly and imports no agent-jobs provider but a repository class, so the agent-jobs module can import it (the worker
 * records, the policy gate asks) without a cycle.
 */
@Module({
    imports: [SettingsModule],
    controllers: [CostsController],
    providers: [CostsRepository, AgentCoordinationRepository, CostsService],
    exports: [CostsService],
})
export class CostsModule {}
