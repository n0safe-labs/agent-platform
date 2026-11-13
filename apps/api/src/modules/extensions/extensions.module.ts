import { Module } from '@nestjs/common';
import { KnowledgeModule } from '@/modules/knowledge/knowledge.module';
import { ExtensionEventsService } from './extension-events.service';
import { ExtensionsController } from './extensions.controller';
import { ExtensionsRepository } from './extensions.repository';
import { ExtensionsService } from './extensions.service';
import { PanelsController } from './panels.controller';
import { PlatformMcpController } from './platform-mcp.controller';
import { PlatformMcpService } from './platform-mcp.service';
import { PromptContextService } from './prompt-context.service';
import { UsageService } from './usage.service';

/**
 * Extensions (FEATURE): runtime for extension plugins (tools, panels, events, prompt text), the feature usage ledger,
 * and the platform MCP endpoint workers use (knowledge and extension tools). Other modules import this one to
 * record usage, emit events, add prompt context and build a job's MCP server entry.
 */
@Module({
    imports: [KnowledgeModule],
    controllers: [ExtensionsController, PanelsController, PlatformMcpController],
    providers: [ExtensionsRepository, ExtensionsService, ExtensionEventsService, PromptContextService, UsageService, PlatformMcpService],
    exports: [ExtensionsService, ExtensionEventsService, PromptContextService, UsageService, PlatformMcpService],
})
export class ExtensionsModule {}
