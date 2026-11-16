import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
    SDK_VERSION,
    parseManifest,
    type ConfigField,
    type NotifierCheck,
    type NotifierPlugin,
    type PlatformNotice,
    type PluginContext,
} from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';

/**
 * The Slack app's own settings, and the channel side of job notices. Slack is neither a source of work nor a code host:
 * it is a door people knock on, so it registers as a notifier; the slash-command controller supplies the HTTP route.
 */
@Injectable()
export class SlackPlugin implements NotifierPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'slack',
        kind: 'notifier',
        name: 'Slack',
        description: 'Signed `/agent` slash command that starts a job, a triage or a study in a linked project, and job notices in a channel.',
        version: '1.0.0',
        sdk: SDK_VERSION,
        homepage: 'https://slack.com',
        config: [
            { type: 'secret', key: 'signingSecret', label: 'Signing secret', required: true, help: 'Slack app, Basic Information, App Credentials, Signing Secret.' },
            { type: 'secret', key: 'botToken', label: 'Bot token (optional)', required: false, help: 'Needed to post job notices in a channel. A token starting with xoxb- with chat:write.' },
            { type: 'text', key: 'channel', label: 'Default channel (optional)', help: 'Channel id (C…) for job notices. Empty = no channel notices.' },
            { type: 'text', key: 'platform', label: 'Work platform', required: true, help: 'The platform the linked projects live on, for example `jira` or `github`.' },
            { type: 'text', key: 'project', label: 'Default project (optional)', help: 'A work scope on that platform (a Jira project key, a repository). Lets people omit it in `/agent`.' },
            { type: 'text', key: 'code', label: 'Fallback code target (optional)', help: '`<code plugin>:<repository>` used when the project has no binding and is not its own repository.' },
        ] satisfies ConfigField[],
    });

    constructor(private readonly registry: PluginRegistry) {}

    onModuleInit(): void {
        this.registry.register(this, 'builtin');
    }

    async check(ctx: PluginContext): Promise<NotifierCheck> {
        if (!ctx.secret('signingSecret')) return { ready: false, detail: 'Add the Slack app Signing Secret, then register the slash command address.' };
        if (!ctx.config.platform) return { ready: false, detail: 'Name the platform the linked projects live on (for example jira).' };
        if (!ctx.secret('botToken') || !ctx.config.channel) return { ready: true, detail: 'The slash command works; add a bot token and channel to also post job notices.' };
        return { ready: true, detail: 'Point the `/agent` slash command at /integrations/slack/commands.' };
    }

    /** Job notices are best effort: the notifier pipeline must not be failed by a missing token or a Slack outage. */
    async notify(ctx: PluginContext, notice: PlatformNotice): Promise<void> {
        const token = ctx.secret('botToken');
        const channel = String(ctx.config.channel ?? '').trim();
        if (!token || !channel) return;
        const lines = [notice.title];
        if (notice.jobId) lines.push(`Job ${notice.jobId}${notice.role ? ` · ${notice.role.replace('_', ' ')}` : ''}`);
        if (notice.url) lines.push(notice.url);
        try {
            const response = await ctx.fetch('https://slack.com/api/chat.postMessage', {
                method: 'POST',
                headers: { 'content-type': 'application/json; charset=utf-8', authorization: `Bearer ${token}` },
                body: JSON.stringify({ channel, text: lines.join('\n') }),
                signal: AbortSignal.timeout(5_000),
            });
            if (!response.ok) ctx.logger.warn(`Slack notice answered ${response.status}`);
        } catch (error) {
            ctx.logger.warn(`Slack notice failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
