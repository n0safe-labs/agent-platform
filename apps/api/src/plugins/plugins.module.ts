import { Module } from '@nestjs/common';
import { BitbucketPluginModule } from './bitbucket/bitbucket.module';
import { ExtensionInstallModule } from './extension-install/extension-install.module';
import { LinearPluginModule } from './linear/linear.module';
import { SlackPluginModule } from './slack/slack.module';
import { WebhookPluginModule } from './webhook/webhook.module';

/**
 * The integration features that live beside the platform plugins: Slack, Linear, Bitbucket, the generic webhook and
 * extension install. Imported once by AppModule; the plugins inside register themselves on boot.
 */
@Module({
    imports: [SlackPluginModule, LinearPluginModule, BitbucketPluginModule, WebhookPluginModule, ExtensionInstallModule],
})
export class PlatformIntegrationsModule {}
