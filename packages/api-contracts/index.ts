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
import { environmentsContract } from './modules/environments';
import { reviewsContract } from './modules/reviews';
import { capabilitiesContract } from './modules/capabilities';
import { knowledgeContract } from './modules/knowledge';
import { extensionsContract } from './modules/extensions';
import { assistantContract } from './modules/assistant';
import { insightsContract } from './modules/insights';
import { settingsContract } from './modules/settings';
import { costsContract } from './modules/costs';
import { schedulesContract } from './modules/schedules';
import { playbooksContract } from './modules/playbooks';
import { documentsContract } from './modules/documents';
import { workflowRunsContract } from './modules/workflow-runs';
import { workflowsContract } from './modules/workflows';
import { skillsContract } from './modules/skills';
import { evalsContract } from './modules/evals';
import { promptPreviewContract } from './modules/prompt-preview';
import { deliveryContract } from './modules/delivery';
import { actionsContract } from './modules/actions';
import { automationsContract } from './modules/automations';
import { retentionContract } from './modules/retention';
import { platformExportContract } from './modules/platform-export';
import { auditContract } from './modules/audit';
import { notificationsContract } from './modules/notifications';
import { runbooksContract } from './modules/runbooks';
import { jobActionsContract } from './modules/job-actions';
import { toolCatalogContract } from './modules/tool-catalog';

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
    /** Environments, and the test runs that checked them */
    environments: environmentsContract,
    /** Reviews and test runs of tickets, releases and commits */
    reviews: reviewsContract,
    /** What agents ask for to finish their work, and the decisions on it */
    capabilities: capabilitiesContract,
    /** External knowledge bases agents can search */
    knowledge: knowledgeContract,
    /** Extension plugins: tools, pages, listeners, and feature usage */
    extensions: extensionsContract,
    /** Plain-language chat that starts reviews, tests and investigations */
    assistant: assistantContract,
    /** What the code host can tell about a repository (pull requests, commits, releases, branches, checks) */
    insights: insightsContract,
    /** Platform-wide settings: registry, effective values, audit */
    settings: settingsContract,
    /** Tokens, cost and budgets */
    costs: costsContract,
    /** Reusable parameterised task templates */
    playbooks: playbooksContract,
    /** Recurring reviews, tests and investigations on a cron schedule */
    schedules: schedulesContract,
    /** Versioned JSON definitions: harnesses, workflows, skills, prompts, evaluations, templates */
    documents: documentsContract,
    /** Compile-time checks of a stored workflow document (also pure functions over a spec) */
    workflows: workflowsContract,
    /** Running workflow documents, their gates and child jobs */
    workflowRuns: workflowRunsContract,
    /** Skill definitions and per-project bindings */
    skills: skillsContract,
    /** Eval suites, cases, experiments and runs */
    evals: evalsContract,
    /** Preview of the prompt and tool policy a job would receive */
    promptPreview: promptPreviewContract,
    /** Delivery gates, security fixes, previews, rollback rehearsals and changesets */
    delivery: deliveryContract,
    /** Contextual actions a person or agent can run on a project or job */
    actions: actionsContract,
    /** Trigger-to-action rules with caps, dry-run and history */
    automations: automationsContract,
    /** Data retention policies and cleanup */
    retention: retentionContract,
    /** Redacted configuration export and previewed import */
    platformExport: platformExportContract,
    /** Audit ledger, team digests and runbooks */
    audit: auditContract,
    notifications: notificationsContract,
    runbooks: runbooksContract,
    /** Actions on a finished job: save its report, investigate its failure */
    jobActions: jobActionsContract,
    /** What tools exist and which roles get them */
    toolCatalog: toolCatalogContract,
});

export type AppContract = typeof appContract;

export * from './modules/index';
