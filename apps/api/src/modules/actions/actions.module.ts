import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { JobActionsModule } from '@/modules/job-actions/job-actions.module';
import { KnowledgeModule } from '@/modules/knowledge/knowledge.module';
import { PlaybooksModule } from '@/modules/playbooks/playbooks.module';
import { SchedulesModule } from '@/modules/schedules/schedules.module';
import { ActionsController } from './actions.controller';
import { ActionsService } from './actions.service';

/**
 * Actions (FEATURE): what a project can do right now, its health, the contextual runs, and the monthly learning schedule.
 * Everything runs through the existing job, playbook and schedule services: nothing here re-implements them.
 */
@Module({
    imports: [AgentJobsModule, JobActionsModule, KnowledgeModule, PlaybooksModule, SchedulesModule],
    controllers: [ActionsController],
    providers: [ActionsService],
    exports: [ActionsService],
})
export class ActionsModule {}
