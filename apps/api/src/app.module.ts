import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ORPCModule } from '@orpc/nest';
import { EnvModule } from './config/env/env.module';
import { DatabaseModule } from './core/database/database.module';
import { httpExceptionInterceptor } from './core/orpc/http-exception-interceptor';
import { PluginsModule } from './core/plugins/plugins.module';
import { GithubPluginModule } from './plugins/github/github-plugin.module';
import { JiraPluginModule } from './plugins/jira/jira-plugin.module';
import { GitlabPluginModule } from './plugins/gitlab/gitlab-plugin.module';
import { LocalPluginModule } from './plugins/local/local-plugin.module';
import { NotifiersPluginModule } from './plugins/notifiers/notifiers.module';
import { ProvidersPluginModule } from './plugins/providers/providers.module';
import { AuthModule } from './core/auth/auth.module';
import { AgentRuntimeModule } from './core/agent-runtime/agent-runtime.module';
import { AgentJobsModule } from './modules/agent-jobs/agent-jobs.module';
import { McpModule } from './modules/mcp/mcp.module';
import { KnowledgeModule } from './modules/knowledge/knowledge.module';
import { HarnessesPluginModule } from './plugins/harnesses/harnesses.module';
import { ExtensionsModule } from './modules/extensions/extensions.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { SettingsModule } from './modules/settings/settings.module';
import { InsightsModule } from './modules/insights/insights.module';
import { PlaybooksModule } from './modules/playbooks/playbooks.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { CostsModule } from './modules/costs/costs.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { EvalsModule } from './modules/evals/evals.module';
import { SkillsModule } from './modules/skills/skills.module';
import { HarnessExecutorModule } from './modules/harness-executor/harness-executor.module';
import { WorkflowRunnerModule } from './modules/workflow-runner/workflow-runner.module';
import { ToolCatalogModule } from './modules/tool-catalog/tool-catalog.module';
import { JobActionsModule } from './modules/job-actions/job-actions.module';
import { DeliveryModule } from './modules/delivery/delivery.module';
import { ActionsModule } from './modules/actions/actions.module';
import { AutomationsModule } from './modules/automations/automations.module';
import { RetentionModule } from './modules/retention/retention.module';
import { PlatformExportModule } from './modules/platform-export/platform-export.module';
import { PlatformIntegrationsModule } from './plugins/plugins.module';
import { AuditModule } from './modules/audit/audit.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { RunbooksModule } from './modules/runbooks/runbooks.module';
import { ObservabilityModule } from './core/observability/observability.module';
import { HealthController } from './modules/health/health.controller';

@Module({
    imports: [
        ScheduleModule.forRoot(),
        EnvModule,
        DatabaseModule,
        PluginsModule,
        GithubPluginModule,
        LocalPluginModule,
        JiraPluginModule,
        GitlabPluginModule,
        ProvidersPluginModule,
        NotifiersPluginModule,
        AuthModule,
        AgentRuntimeModule,
        AgentJobsModule,
        McpModule,
        KnowledgeModule,
        HarnessesPluginModule,
        ExtensionsModule,
        AssistantModule,
        SettingsModule,
        InsightsModule,
        SchedulesModule,
        PlaybooksModule,
        CostsModule,
        DocumentsModule,
        EvalsModule,
        SkillsModule,
        HarnessExecutorModule,
        WorkflowRunnerModule,
        ToolCatalogModule,
        JobActionsModule,
        DeliveryModule,
        ActionsModule,
        AutomationsModule,
        RetentionModule,
        PlatformExportModule,
        PlatformIntegrationsModule,
        AuditModule,
        NotificationsModule,
        RunbooksModule,
        ObservabilityModule,
        // oRPC serves the contract procedures declared by the feature controllers.
        // Services throw Nest HttpExceptions; translate them so callers get 400/404/409 instead of 500.
        ORPCModule.forRoot({ interceptors: [httpExceptionInterceptor] }),
    ],
    controllers: [HealthController],
})
export class AppModule {}
