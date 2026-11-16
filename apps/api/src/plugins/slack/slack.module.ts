import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { SlackController } from './slack.controller';
import { SlackPlugin } from './slack.plugin';
import { SlackProjectsService } from './slack-projects.service';

/** Slack app: signed `/agent` slash command, job creation in the linked project, and channel notices. */
@Module({
    imports: [AgentJobsModule],
    controllers: [SlackController],
    providers: [SlackPlugin, SlackProjectsService],
})
export class SlackPluginModule {}
