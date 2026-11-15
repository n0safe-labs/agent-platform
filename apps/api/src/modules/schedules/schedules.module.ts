import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { ScheduleRunnerService } from './schedule-runner.service';
import { SchedulesController } from './schedules.controller';
import { AgentSchedulesRepository } from './schedules.repository';
import { SchedulesService } from './schedules.service';

/** Schedules (recurring reviews, tests, investigations and playbook runs). A tick every 30 seconds starts what is due. */
@Module({
    imports: [AgentJobsModule],
    controllers: [SchedulesController],
    providers: [AgentSchedulesRepository, ScheduleRunnerService, SchedulesService],
})
export class SchedulesModule {}
