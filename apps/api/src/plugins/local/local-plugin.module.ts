import { Module } from '@nestjs/common';
import { LocalPlatformPlugin, LocalGateway } from './local.plugin';

@Module({ providers: [LocalGateway, LocalPlatformPlugin], exports: [LocalPlatformPlugin] })
export class LocalPluginModule {}
