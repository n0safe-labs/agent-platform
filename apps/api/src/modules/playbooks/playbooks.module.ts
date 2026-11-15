import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { PlaybooksController } from './playbooks.controller';
import { PlaybooksRepository } from './playbooks.repository';
import { PlaybooksService } from './playbooks.service';

/**
 * Playbooks (FEATURE): reusable, parameterised task templates that start reviews, tests and investigations. Other modules (the
 * assistant, schedules) import this module and call `PlaybooksService.run`.
 */
@Module({
    imports: [AgentJobsModule],
    controllers: [PlaybooksController],
    providers: [PlaybooksRepository, PlaybooksService],
    exports: [PlaybooksService],
})
export class PlaybooksModule {}
