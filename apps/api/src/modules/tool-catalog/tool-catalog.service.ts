import { Injectable } from '@nestjs/common';
import { NATIVE_TOOLS } from '@agent-platform/plugin-sdk';
import { TOOL_OPTIONS } from '@/plugins/harnesses/harness-config';
import { AGENT_ROLES, type AgentRole } from '@/modules/agent-jobs/utils/roles';
import { PLATFORM_TOOLS, toolboxFor } from '@/modules/extensions/platform-mcp-toolbox';
import type { CatalogTool } from '@agent-platform/api-contracts';

/** What each native tool touches. The harness config owns its label and one-line hint. */
const NATIVE_ACCESS: Record<(typeof NATIVE_TOOLS)[number], { access: CatalogTool['access']; write: boolean }> = {
    list_files: { access: 'read', write: false },
    read_file: { access: 'read', write: false },
    search: { access: 'read', write: false },
    find_files: { access: 'read', write: false },
    write_file: { access: 'write', write: true },
    replace_in_file: { access: 'write', write: true },
    delete_file: { access: 'write', write: true },
    move_file: { access: 'write', write: true },
    run_command: { access: 'shell', write: true },
    git_status: { access: 'read', write: false },
    git_diff: { access: 'read', write: false },
    todo_write: { access: 'read', write: false },
};

/** Which roles the platform offers a tool to, with the default toolbox context (tickets yes, follow-ups on). */
const platformRoles = (name: string): string[] => AGENT_ROLES.filter((role) => toolboxFor({ role }).some((tool) => tool.name === name));

/** The catalogue as data: nothing here reads or writes anything. `role` only marks each tool available or not. */
export function toolCatalogue(role?: AgentRole): CatalogTool[] {
    const native: CatalogTool[] = TOOL_OPTIONS.map(({ value, label, hint }) => ({
        id: value,
        name: label,
        source: 'native',
        description: hint,
        access: NATIVE_ACCESS[value].access,
        write: NATIVE_ACCESS[value].write,
        approval: null,
        roles: [...AGENT_ROLES],
        available: true,
    }));
    const platform: CatalogTool[] = PLATFORM_TOOLS.map((spec) => {
        const roles = platformRoles(spec.name);
        return {
            id: spec.name,
            name: spec.name,
            source: 'platform',
            description: spec.description,
            access: 'platform',
            write: spec.write,
            approval: spec.sensitivity,
            roles,
            available: role ? roles.includes(role) : true,
        };
    });
    return [...native, ...platform];
}

/** Read-only catalogue, no database: the native toolset, the platform MCP toolbox and the roles each tool reaches. */
@Injectable()
export class ToolCatalogService {
    list(role?: AgentRole): CatalogTool[] {
        return toolCatalogue(role);
    }
}
