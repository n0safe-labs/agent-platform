import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { SettingsModule } from '@/modules/settings/settings.module';
import { InsightsModule } from '@/modules/insights/insights.module';
import { KnowledgeModule } from '@/modules/knowledge/knowledge.module';
import { PlaybooksModule } from '@/modules/playbooks/playbooks.module';
import { AssistantAgentsService } from './assistant-agents.service';
import { AssistantToolsService } from './assistant-tools';
import { AssistantController } from './assistant.controller';
import { AssistantRepository } from './assistant.repository';
import { AssistantService } from './assistant.service';

/**
 * Assistant (FEATURE): plain-language chat that looks things up and starts reviews, tests and investigations on the person's
 * behalf, with the person's rights. It talks to an AI provider that can chat (see `AGENT_ASSISTANT_PROVIDER`).
 */
@Module({
    imports: [AgentJobsModule, PlaybooksModule, InsightsModule, KnowledgeModule, SettingsModule],
    controllers: [AssistantController],
    providers: [AssistantRepository, AssistantAgentsService, AssistantToolsService, AssistantService],
})
export class AssistantModule {}
