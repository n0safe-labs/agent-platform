import { Module } from '@nestjs/common';
import { BitbucketPlatformPlugin } from './bitbucket.plugin';

@Module({ providers: [BitbucketPlatformPlugin], exports: [BitbucketPlatformPlugin] })
export class BitbucketPluginModule {}
