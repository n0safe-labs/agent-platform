import { Module } from '@nestjs/common';
import { JiraPlatformPlugin } from './jira.plugin';

@Module({ providers: [JiraPlatformPlugin], exports: [JiraPlatformPlugin] })
export class JiraPluginModule {}
