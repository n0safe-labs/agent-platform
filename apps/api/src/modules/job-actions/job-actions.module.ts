import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { KnowledgeModule } from '@/modules/knowledge/knowledge.module';
import { JobActionsController } from './controllers/job-actions.controller';
import { JobActionsService } from './job-actions.service';

/**
 * Job Actions (FEATURE): keep a finished job's report as a project note, or start an investigator for its failure.
 */
@Module({
    imports: [AgentJobsModule, KnowledgeModule],
    controllers: [JobActionsController],
    providers: [JobActionsService],
    exports: [JobActionsService],
})
export class JobActionsModule {}
