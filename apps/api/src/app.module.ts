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
import { HarnessesPluginModule } from './plugins/harnesses/harnesses.module';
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
        HarnessesPluginModule,
        // oRPC serves the contract procedures declared by the feature controllers.
        // Services throw Nest HttpExceptions; translate them so callers get 400/404/409 instead of 500.
        ORPCModule.forRoot({ interceptors: [httpExceptionInterceptor] }),
    ],
    controllers: [HealthController],
})
export class AppModule {}
