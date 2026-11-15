import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { WorkflowRunnerService } from './workflow-runner.service';
import { WorkflowRunnerTicker } from './workflow-runner.ticker';
import { WorkflowRunsController } from './workflow-runs.controller';
import { WorkflowsController } from './workflows.controller';

/**
 * Workflow Runner (FEATURE): executes versioned `workflow` documents as durable `workflow-run` documents, delegating
 * every agent step to an ordinary agent job.
 */
@Module({
    imports: [DocumentsModule, AgentJobsModule],
    controllers: [WorkflowRunsController, WorkflowsController],
    providers: [WorkflowRunnerService, WorkflowRunnerTicker],
    exports: [WorkflowRunnerService],
})
export class WorkflowRunnerModule {}
