import { Controller, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash } from 'crypto';
import type { AgentRole } from '@/modules/agent-jobs/utils/roles';
import { AgentJobsService } from '@/modules/agent-jobs/services/agent-jobs.service';
import { Public } from '@/core/auth/decorators';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { slackDeliveryAuthentic } from './slack-signature';
import { parseSlackCommand, parseSlackForm, type SlackAction } from './slack-command';
import { SlackClient, SlackError } from './slack.client';
import { SlackProjectsService } from './slack-projects.service';

const ROLE: Record<SlackAction, AgentRole> = { job: 'issue_solver', triage: 'issue_triage', learn: 'investigator' };

async function readRawBody(request: Request & { rawBody?: Buffer }): Promise<string> {
    if (request.rawBody) return request.rawBody.toString('utf8');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * `POST /integrations/slack/commands` — the URL registered as the `/agent` slash command.
 *
 * Slack answers must be 200 with a message, even when the request is refused, so the person sees why; the exception is
 * a bad signature, which is a 401 and says nothing about the workspace.
 */
@Public()
@Controller('integrations/slack')
export class SlackController {
    constructor(
        private readonly registry: PluginRegistry,
        private readonly jobs: AgentJobsService,
        private readonly projects: SlackProjectsService,
    ) {}

    @Post('commands')
    @HttpCode(200)
    async command(@Req() request: Request & { rawBody?: Buffer }, @Res() response: Response) {
        if (!(await this.registry.isEnabled('slack'))) return response.status(404).json({ message: 'The Slack app is turned off' });
        const ctx = await this.registry.context('slack');
        const secret = ctx.secret('signingSecret') ?? '';
        const rawBody = await readRawBody(request);
        const headers: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(request.headers)) headers[name.toLowerCase()] = Array.isArray(value) ? value[0] : value;
        // The body is verified before anything is parsed.
        if (!slackDeliveryAuthentic(secret, { headers, rawBody })) throw new UnauthorizedException('Invalid Slack signature');

        const form = parseSlackForm(rawBody);
        const platform = String(ctx.config.platform ?? '').trim();
        if (!platform) return this.say(response, 'The Slack app has no work platform configured. An administrator must set one on the Extensions page.');
        const parsed = parseSlackCommand(form.text, { project: String(ctx.config.project ?? '').trim() || null });
        if ('error' in parsed) return this.say(response, parsed.error);

        // The project must be one the platform actually exposes to the bot: a typo never becomes a job.
        try {
            const { facet } = await this.registry.workSource(platform);
            const scopes = await facet.listScopes(ctx);
            if (!scopes.some((scope) => scope.id === parsed.project)) return this.say(response, `“${parsed.project}” is not a project the bot can see on ${platform}.`);
        } catch (error) {
            return this.say(response, `The work platform “${platform}” is not ready: ${error instanceof Error ? error.message : 'unknown error'}`);
        }

        const target = await this.projects.resolve(platform, parsed.project ?? '', String(ctx.config.code ?? '').trim() || null);
        if ('error' in target) return this.say(response, target.error);

        const actor = form.user_name ? `slack:${form.user_name}` : `slack:${form.user_id ?? 'unknown'}`;
        const idempotencyKey = `slack:${form.team_id ?? ''}:${form.channel_id ?? ''}:${form.trigger_id ?? createHash('sha256').update(`${actor}:${parsed.action}:${parsed.project}:${parsed.request}`).digest('hex')}`;
        let created;
        try {
            created = await this.jobs.createJob({
                repositoryFullName: target.repository,
                sourcePlugin: platform,
                sourceScope: parsed.project,
                codePlugin: target.codePlugin,
                issueNumber: 0,
                issueTitle: parsed.request.slice(0, 200),
                prompt: parsed.request,
                baseRef: target.baseRef,
                trigger: 'manual',
                triggerActor: actor,
                role: ROLE[parsed.action],
                targetType: 'task',
                idempotencyKey,
            });
        } catch (error) {
            ctx.logger.warn(`Slack command failed: ${error instanceof Error ? error.message : String(error)}`);
            return this.say(response, `Could not start that: ${error instanceof Error ? error.message : 'unknown error'}`);
        }

        const verb = parsed.action === 'triage' ? 'triage' : parsed.action === 'learn' ? 'study' : 'job';
        const text = created.created
            ? `Started ${verb} ${created.job.id} in ${parsed.project}${created.job.role === 'issue_solver' ? '' : ` (${created.job.role.replace('_', ' ')})`}.`
            : `That request is already running as ${created.job.id} in ${parsed.project}.`;
        // The channel notice is best effort: a missing token must not undo a job that already exists.
        const botToken = ctx.secret('botToken');
        const channel = String(ctx.config.channel ?? '').trim();
        if (botToken && channel) {
            new SlackClient(ctx.fetch)
                .postMessage(botToken, channel, text)
                .catch((error) => ctx.logger.warn(`Slack channel notice failed: ${error instanceof SlackError ? error.message : String(error)}`));
        }
        return this.say(response, text);
    }

    private say(response: Response, text: string) {
        return response.status(200).json({ response_type: 'in_channel', text });
    }
}
