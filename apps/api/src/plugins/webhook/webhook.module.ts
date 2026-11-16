import { Module } from '@nestjs/common';
import { WebhookPlatformPlugin } from './webhook.plugin';

@Module({ providers: [WebhookPlatformPlugin], exports: [WebhookPlatformPlugin] })
export class WebhookPluginModule {}
