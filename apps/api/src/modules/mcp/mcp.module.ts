import { Module } from '@nestjs/common';
import { AgentMcpServersRepository } from './repositories/agent-mcp-servers.repository';
import { McpService } from './services/mcp.service';
import { McpController } from './controllers/mcp.controller';

/**
 * MCP (FEATURE)
 *
 * Registry of Model Context Protocol servers: administrators configure them, agent jobs use
 * their tools and context. `McpService.enabledForWorkers()` feeds the worker environment.
 */
@Module({
    controllers: [McpController],
    providers: [AgentMcpServersRepository, McpService],
    exports: [McpService],
})
export class McpModule {}
