import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { SlackController } from './slack.controller';
import { SlackThreadsController } from './slack-threads.controller';
import { SlackPlugin } from './slack.plugin';
import { SlackProjectsService } from './slack-projects.service';

/** Slack app: signed `/agent` slash command, job creation in the linked project, channel notices and their threads. */
@Module({
    imports: [AgentJobsModule],
    controllers: [SlackController, SlackThreadsController],
    providers: [SlackPlugin, SlackProjectsService],
})
export class SlackPluginModule {}
