import { Module, forwardRef } from '@nestjs/common';
import { AgentRuntimeModule } from '@/core/agent-runtime/agent-runtime.module';
import { McpModule } from '@/modules/mcp/mcp.module';
import { AgentJobsController } from './controllers/agent-jobs.controller';
import { CodeHostController } from './controllers/code-host.controller';
import { PluginRoutesController } from './controllers/plugin-routes.controller';
import { BindingsController } from './controllers/bindings.controller';
import { RoutingController } from './controllers/routing.controller';
import { AgentEventsController, AgentJobsEventsController } from './controllers/agent-events.controller';
import { AgentJobsRepository } from './repositories/agent-jobs.repository';
import { AgentJobEventsRepository } from './repositories/agent-job-events.repository';
import { AgentRepositoryConfigsRepository } from './repositories/agent-repository-configs.repository';
import { AgentProjectPoliciesRepository } from './repositories/agent-project-policies.repository';
import { AgentBindingsRepository } from './repositories/agent-bindings.repository';
import { AgentProviderRulesRepository } from './repositories/agent-provider-rules.repository';
import { BindingService } from './services/binding.service';
import { PlatformEventsController } from './controllers/platform-events.controller';
import { PoliciesController } from './controllers/policies.controller';
import { FollowUpService } from './services/follow-up.service';
import { PolicyService } from './policy/policy.service';
import { AgentWebhookDeliveriesRepository } from './repositories/agent-webhook-deliveries.repository';
import { AgentJobEventsService } from './services/agent-job-events.service';
import { AgentJobsService } from './services/agent-jobs.service';
import { AgentTriggerService } from './services/agent-trigger.service';
import { AgentWorkerService } from './services/agent-worker.service';
import { AgentPublicationService } from './services/agent-publication.service';
import { AgentSpawnService } from './services/agent-spawn.service';
import { AgentWorkspaceService } from './services/agent-workspace.service';
import { AgentSchedulerService } from './services/agent-scheduler.service';
import { SimilarIssuesService } from './services/similar-issues.service';
import { ProjectsController } from './controllers/projects.controller';
import { AgentProjectAccessRepository } from './repositories/agent-project-access.repository';
import { ProjectAccessService } from './services/project-access.service';
import { LinksController } from './controllers/links.controller';
import { ScopesController } from './controllers/scopes.controller';
import { AgentScopedSettingsRepository } from './repositories/agent-scoped-settings.repository';
import { ScopedSettingsService } from './services/scoped-settings.service';
import { ContextRequestsService } from './services/context-requests.service';
import { AgentEnvironmentsRepository } from './repositories/agent-environments.repository';
import { EnvironmentsService } from './services/environments.service';
import { ReviewsService } from './services/reviews.service';
import { EnvironmentsController } from './controllers/environments.controller';
import { ReviewsController } from './controllers/reviews.controller';
import { AgentCapabilitiesRepository } from './repositories/agent-capabilities.repository';
import { CapabilitiesService } from './services/capabilities.service';
import { CapabilitiesController } from './controllers/capabilities.controller';
import { ExtensionsModule } from '@/modules/extensions/extensions.module';
import { SettingsModule } from '@/modules/settings/settings.module';
import { KnowledgeModule } from '@/modules/knowledge/knowledge.module';
import { AgentPlatformLinksRepository } from './repositories/agent-platform-links.repository';
import { PlatformLinksService } from './services/platform-links.service';
import { AgentMemoriesRepository } from './repositories/agent-memories.repository';
import { AgentCoordinationRepository } from './repositories/agent-coordination.repository';
import { AgentCheckpointsRepository } from './repositories/agent-checkpoints.repository';
import { SharedMemoryService } from './services/shared-memory.service';
import { ActivityService } from './services/activity.service';
import { AgentSideEffectsService } from './services/agent-side-effects.service';
import { OrchestratorService } from './services/orchestrator.service';
import { AgentJobControlService } from './services/agent-job-control.service';
import { AgentCheckpointsService } from './services/agent-checkpoints.service';
import { AgentRuntimeCapabilitiesService } from './services/agent-runtime-capabilities.service';
import { CiFollowUpService } from './services/ci-followup.service';
import { CiInvestigationService } from './services/ci-investigation.service';
import { InsightsModule } from '@/modules/insights/insights.module';
import { CostsModule } from '@/modules/costs/costs.module';
import { PromptPreviewModule } from '@/modules/prompt-preview/prompt-preview.module';
import { HarnessExecutorModule } from '@/modules/harness-executor/harness-executor.module';
import { SkillsModule } from '@/modules/skills/skills.module';
import { EvalsModule } from '@/modules/evals/evals.module';
import { OrchestratorController } from './controllers/orchestrator.controller';
import { JobArtifactsController } from './controllers/job-artifacts.controller';
import { JobDiffController } from './controllers/job-diff.controller';
import { JobBestOfNController } from './controllers/job-best-of-n.controller';
import { JobObservabilityController } from './controllers/job-observability.controller';
import { JobSessionSearchController } from './controllers/job-session-search.controller';
import { JobSavedViewsController } from './controllers/job-saved-views.controller';
import { JobSavedViewsRepository } from './repositories/job-saved-views.repository';
import { JobSavedViewsService } from './services/job-saved-views.service';
import { JobSessionSearchService } from './services/job-session-search.service';
import { AgentArtifactsService } from './orchestration/artifact-store.service';
import { JobDiffService } from './orchestration/job-diff.service';
import { BestOfNJobsService } from './orchestration/best-of-n-jobs.service';
import { OrphanCleanupService } from './orchestration/orphan-cleanup.service';
import { JobBranchingService } from './orchestration/job-branching.service';
import { JobDependenciesService } from './orchestration/job-dependencies.service';
import { DependencyWatcherService } from './orchestration/dependency-watcher.service';
import { CrossAgentTraceService } from './telemetry/cross-agent-trace.service';
import { FailureAutopsyService } from './telemetry/failure-autopsy.service';
import { CostBreakerService } from './telemetry/cost-breaker.service';
import { CostBreakerWatcherService } from './telemetry/cost-breaker-watcher.service';

/**
 * Agent Jobs (FEATURE)
 *
 * Ticket/issue/PR-driven, Docker-isolated coding-agent jobs: durable state, mentions
 * and roles, bindings from a source of work to a code repository, AI routing rules,
 * cross-repo scoping, sub-agents, SSE streaming.
 */
@Module({
    imports: [AgentRuntimeModule, McpModule, SettingsModule, ExtensionsModule, KnowledgeModule, InsightsModule, CostsModule, PromptPreviewModule, HarnessExecutorModule, SkillsModule, forwardRef(() => EvalsModule)],
    controllers: [
        AgentJobsController,
        CodeHostController,
        PoliciesController,
        PluginRoutesController,
        BindingsController,
        RoutingController,
        AgentJobsEventsController,
        AgentEventsController,
        PlatformEventsController,
        ProjectsController,
        LinksController,
        ScopesController,
        OrchestratorController,
        EnvironmentsController,
        ReviewsController,
        CapabilitiesController,
        JobArtifactsController,
        JobDiffController,
        JobBestOfNController,
        JobObservabilityController,
        JobSessionSearchController,
        JobSavedViewsController,
    ],
    providers: [
        AgentJobsRepository,
        AgentJobEventsRepository,
        AgentRepositoryConfigsRepository,
        AgentProjectPoliciesRepository,
        AgentBindingsRepository,
        AgentProviderRulesRepository,
        BindingService,
        PolicyService,
        FollowUpService,
        AgentWebhookDeliveriesRepository,
        AgentJobEventsService,
        AgentJobsService,
        AgentTriggerService,
        AgentPublicationService,
        AgentWorkspaceService,
        AgentSpawnService,
        AgentWorkerService,
        AgentSchedulerService,
        SimilarIssuesService,
        AgentProjectAccessRepository,
        ProjectAccessService,
        AgentPlatformLinksRepository,
        PlatformLinksService,
        AgentScopedSettingsRepository,
        ScopedSettingsService,
        ContextRequestsService,
        AgentMemoriesRepository,
        AgentCoordinationRepository,
        AgentCheckpointsRepository,
        SharedMemoryService,
        ActivityService,
        AgentSideEffectsService,
        OrchestratorService,
        AgentJobControlService,
        AgentCheckpointsService,
        AgentRuntimeCapabilitiesService,
        AgentEnvironmentsRepository,
        EnvironmentsService,
        ReviewsService,
        AgentCapabilitiesRepository,
        CapabilitiesService,
        CiFollowUpService,
        CiInvestigationService,
        AgentArtifactsService,
        JobDiffService,
        BestOfNJobsService,
        OrphanCleanupService,
        CrossAgentTraceService,
        FailureAutopsyService,
        JobBranchingService,
        JobDependenciesService,
        JobSessionSearchService,
        JobSavedViewsRepository,
        JobSavedViewsService,
        DependencyWatcherService,
        CostBreakerService,
        CostBreakerWatcherService,
    ],
    exports: [AgentJobsService, AgentJobsRepository, ReviewsService, EnvironmentsService, CapabilitiesService, SharedMemoryService, OrchestratorService, ActivityService, AgentJobControlService],
})
export class AgentJobsModule {}
