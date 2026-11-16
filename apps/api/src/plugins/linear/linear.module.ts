import { Module } from '@nestjs/common';
import { LinearPlatformPlugin } from './linear.plugin';

@Module({ providers: [LinearPlatformPlugin], exports: [LinearPlatformPlugin] })
export class LinearPluginModule {}
