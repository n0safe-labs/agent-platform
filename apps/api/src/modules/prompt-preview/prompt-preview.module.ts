import { Module } from '@nestjs/common';
import { KnowledgeModule } from '@/modules/knowledge/knowledge.module';
import { ExtensionsModule } from '@/modules/extensions/extensions.module';
import { AgentJobsRepository } from '@/modules/agent-jobs/repositories/agent-jobs.repository';
import { AgentRepositoryConfigsRepository } from '@/modules/agent-jobs/repositories/agent-repository-configs.repository';
import { AgentMemoriesRepository } from '@/modules/agent-jobs/repositories/agent-memories.repository';
import { AgentEnvironmentsRepository } from '@/modules/agent-jobs/repositories/agent-environments.repository';
import { SharedMemoryService } from '@/modules/agent-jobs/services/shared-memory.service';
import { EnvironmentsService } from '@/modules/agent-jobs/services/environments.service';
import { PromptPreviewController } from './prompt-preview.controller';
import { PromptPreviewService } from './prompt-preview.service';
import { PromptSectionsRepository } from './prompt-sections.repository';
import { PromptSectionsService } from './prompt-sections.service';
import { McpDiscoveryService } from './mcp-discovery.service';

/**
 * Prompt preview (FEATURE): what a job will be told before it runs, the section toggles a project sets, and the token
 * estimate that warns about an oversized section. It imports no agent-jobs module (only its injectable pieces), so the
 * agent-jobs module can import this one and share the toggles and the repository-instruction reader with the worker.
 */
@Module({
    imports: [KnowledgeModule, ExtensionsModule],
    controllers: [PromptPreviewController],
    providers: [
        PromptSectionsRepository,
        PromptSectionsService,
        AgentJobsRepository,
        AgentRepositoryConfigsRepository,
        AgentMemoriesRepository,
        AgentEnvironmentsRepository,
        SharedMemoryService,
        EnvironmentsService,
        PromptPreviewService,
        McpDiscoveryService,
    ],
    exports: [PromptPreviewService, PromptSectionsService, McpDiscoveryService],
})
export class PromptPreviewModule {}
