import { Module } from '@nestjs/common';
import { BotService } from './bot.service';
import { GitHubAppService } from './github-app.service';
import { GithubAppsRepository, GithubInstallationsRepository, GithubRepositoriesRepository } from './github-apps.repository';
import { GithubGateway } from './github.gateway';
import { GithubOAuthService } from './github-oauth.service';
import { GithubSpeaker } from './github-speaker.service';
import { GithubPlatformPlugin } from './github.plugin';
import { GithubOperationsService } from './github-operations.service';

/**
 * First-party GitHub plugin: everything GitHub-specific (App registration, webhooks, OAuth, installation tokens,
 * Projects, the speaking account) lives in this module. It registers itself with the PluginRegistry on start.
 */
@Module({
    providers: [
        GithubAppsRepository,
        GithubInstallationsRepository,
        GithubRepositoriesRepository,
        GitHubAppService,
        BotService,
        GithubOAuthService,
        GithubSpeaker,
        GithubGateway,
        GithubOperationsService,
        GithubPlatformPlugin,
    ],
    exports: [GithubPlatformPlugin, GitHubAppService, GithubRepositoriesRepository],
})
export class GithubPluginModule {}
