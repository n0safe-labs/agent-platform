/**
 * MCP discovery: what a run can actually call, decided once at run start.
 *
 * The platform server, the project's extension tools and the project's MCP servers overlap, and the role narrows them
 * (read-only roles never get a writing tool). This reports the effective set instead of making the prompt guess, and
 * leaves a one-line note the worker can put in front of the agent.
 */
import { READ_ONLY_ROLES } from '@/modules/agent-jobs/utils/roles';

export interface DiscoveredMcpTool {
    name: string;
    source: 'platform' | 'extension' | 'server';
    access: 'read' | 'write';
}

export interface EffectiveMcp {
    role: string;
    tools: DiscoveredMcpTool[];
    /** Project MCP servers that are on (empty means the globally enabled ones, as the worker already applies). */
    servers: string[];
    /** Tools the role or the project ruled out, with why. Never silently dropped. */
    skipped: Array<{ name: string; reason: string }>;
}

/**
 * Defence in depth: `toolboxFor` and `toolsForJob` already filter by role, but a caller may pass a wider set. A tool
 * that writes is removed for a read-only role, and reported as skipped.
 */
export function scopeMcpByRole(tools: readonly DiscoveredMcpTool[], role: string): { tools: DiscoveredMcpTool[]; skipped: EffectiveMcp['skipped'] } {
    const readOnly = (READ_ONLY_ROLES as readonly string[]).includes(role);
    const kept: DiscoveredMcpTool[] = [];
    const skipped: EffectiveMcp['skipped'] = [];
    for (const tool of tools) {
        if (readOnly && tool.access === 'write') skipped.push({ name: tool.name, reason: `read-only role ${role}` });
        else kept.push(tool);
    }
    return { tools: kept.sort((left, right) => left.name.localeCompare(right.name)), skipped };
}

/** One line for the prompt: what this run can call, grouped by where it comes from. */
export function discoveryNote(effective: Pick<EffectiveMcp, 'tools' | 'servers'>): string {
    const of = (source: DiscoveredMcpTool['source']) => effective.tools.filter((tool) => tool.source === source).map((tool) => tool.name);
    const parts: string[] = [];
    const platform = of('platform');
    if (platform.length) parts.push(`platform: ${platform.join(', ')}`);
    const extensions = of('extension');
    if (extensions.length) parts.push(`project extensions: ${extensions.join(', ')}`);
    const servers = of('server');
    if (servers.length) parts.push(`project MCP servers: ${servers.join(', ')}`);
    else if (effective.servers.length) parts.push(`project MCP servers: ${effective.servers.join(', ')} (their tools are discovered by the client)`);
    return parts.length ? `MCP tools for this run, after role scoping — ${parts.join('; ')}.` : 'No MCP tools are available to this run.';
}
