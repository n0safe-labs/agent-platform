import { oc } from '@orpc/contract';
import { agentJobsContract } from './modules/agent-jobs';
import { codeHostContract } from './modules/code-host';
import { pluginsContract } from './modules/plugins';
import { policiesContract } from './modules/policies';
import { authContract } from './modules/auth';
import { bindingsContract } from './modules/bindings';
import { routingContract } from './modules/routing';
import { mcpContract } from './modules/mcp';
import { projectsContract } from './modules/projects';
import { linksContract } from './modules/links';
import { scopesContract } from './modules/scopes';
import { orchestratorContract } from './modules/orchestrator';

/**
 * Agent Platform - main API contract.
 */
export const appContract = oc.router({
    /** Issue/PR-driven, Docker-isolated coding agent jobs */
    agentJobs: agentJobsContract,
    /** Platform plugins (GitHub, Jira...): bot, installations, scopes, repositories, pickers */
    codeHost: codeHostContract,
    /** Installed plugins and their settings */
    plugins: pluginsContract,
    /** Per-project policy overlays */
    policies: policiesContract,
    /** Users (allowlist) and API tokens */
    auth: authContract,
    /** Which code a work scope is applied against (Jira project -> GitHub repository) */
    bindings: bindingsContract,
    /** Which AI provider/model serves which work */
    routing: routingContract,
    /** MCP servers agent jobs can use for tools and context */
    mcp: mcpContract,
    /** What each project's agent may read or change, and the access it asked for */
    projects: projectsContract,
    /** Links between platforms: what work may reach on another platform */
    links: linksContract,
    /** Settings for one project, repository, board or epic */
    scopes: scopesContract,
    /** The global orchestrator and the shared memory */
    orchestrator: orchestratorContract,
});

export type AppContract = typeof appContract;

export * from './modules/index';
