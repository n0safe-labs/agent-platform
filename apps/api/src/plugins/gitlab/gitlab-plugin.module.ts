import { Module } from '@nestjs/common';
import { GitlabPlatformPlugin } from './gitlab.plugin';

@Module({ providers: [GitlabPlatformPlugin], exports: [GitlabPlatformPlugin] })
export class GitlabPluginModule {}
