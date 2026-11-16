import { Injectable } from '@nestjs/common';
import type { AgentJob } from '@/config/drizzle/schema';
import type { AgentRepositoryConfig } from '@/config/drizzle/schema';
import { ExtensionsService } from '@/modules/extensions/extensions.service';
import { followUpOf, toolboxFor } from '@/modules/extensions/platform-mcp-toolbox';
import { discoveryNote, scopeMcpByRole, type DiscoveredMcpTool, type EffectiveMcp } from './mcp-discovery';

/**
 * Discovers the platform and project MCP tools a job can use, at run start, and scopes them by role. Project MCP
 * servers themselves are not probed here (that would add a network hop to every run); the client discovers their tools
 * and the effective set reports the servers that are on. Extension tools are already narrowed by the project's grants.
 */
@Injectable()
export class McpDiscoveryService {
    constructor(private readonly extensions: ExtensionsService) {}

    async discover(job: Pick<AgentJob, 'role' | 'policySnapshot' | 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'id'>, config: Pick<AgentRepositoryConfig, 'mcpServers'> | null = null): Promise<EffectiveMcp & { note: string }> {
        const platform: DiscoveredMcpTool[] = toolboxFor({
            role: job.role,
            followUp: followUpOf(job),
        }).map((tool) => ({ name: tool.name, source: 'platform', access: tool.write ? 'write' : 'read' }));

        const offered = await this.extensions
            .toolsForJob({ ...job, sourcePlugin: job.sourcePlugin, sourceScope: job.sourceScope ?? job.repositoryFullName })
            .catch(() => []);
        const extension: DiscoveredMcpTool[] = offered.map(({ pluginId, tool }) => ({ name: `${pluginId}__${tool.name}`, source: 'extension', access: tool.readOnly ? 'read' : 'write' }));

        const configured = config?.mcpServers ?? {};
        const servers = Object.entries(configured)
            .filter(([, value]) => value?.enabled !== false)
            .map(([name]) => name)
            .sort();
        const serverTools: DiscoveredMcpTool[] = servers.map((name) => ({ name, source: 'server', access: 'read' }));

        const scoped = scopeMcpByRole([...platform, ...extension, ...serverTools], job.role);
        return { role: job.role, tools: scoped.tools, servers, skipped: scoped.skipped, note: discoveryNote({ tools: scoped.tools, servers }) };
    }
}
