import { BadGatewayException, BadRequestException, Body, Controller, Get, NotFoundException, Post, Query } from '@nestjs/common';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { SlackClient, SlackError } from './slack.client';
import { SLACK_MESSAGES_KEY, type SlackNoticeRecord } from './slack.plugin';

/**
 * Threads of the messages the bot posted: read the replies and answer in-thread from the dashboard. Not `@Public`:
 * the global guard requires a signed-in person, and an administrator for the reply.
 */
@Controller('integrations/slack')
export class SlackThreadsController {
    constructor(private readonly registry: PluginRegistry) {}

    private async context() {
        if (!(await this.registry.isEnabled('slack'))) throw new NotFoundException('The Slack app is turned off');
        return await this.registry.context('slack');
    }

    @Get('messages')
    async messages() {
        const ctx = await this.context();
        const messages = (await ctx.store.get<SlackNoticeRecord[]>(SLACK_MESSAGES_KEY)) ?? [];
        return { ok: true, configured: Boolean(ctx.secret('botToken')), channel: String(ctx.config.channel ?? '').trim() || null, messages };
    }

    @Get('thread')
    async thread(@Query('channel') channel?: string, @Query('ts') ts?: string) {
        const ctx = await this.context();
        const token = ctx.secret('botToken');
        if (!token) throw new BadRequestException('Slack has no bot token: add one on the Platforms page to read threads');
        const where = (channel ?? '').trim();
        const parent = (ts ?? '').trim();
        if (!where || !parent) throw new BadRequestException('channel and ts are required');
        try {
            const messages = await new SlackClient(ctx.fetch).replies(token, where, parent);
            return {
                ok: true,
                channel: where,
                ts: parent,
                messages: messages.map((message) => ({ ts: message.ts, user: message.user ?? null, bot: Boolean(message.bot_id), text: message.text ?? '' })),
            };
        } catch (error) {
            if (error instanceof SlackError) throw new BadRequestException(error.message);
            throw new BadGatewayException('Could not read that Slack thread');
        }
    }

    @Post('thread/reply')
    async reply(@Body() body: { channel?: string; ts?: string; text?: string }) {
        const ctx = await this.context();
        const token = ctx.secret('botToken');
        if (!token) throw new BadRequestException('Slack has no bot token: add one on the Platforms page to reply in threads');
        const channel = (body.channel ?? '').trim();
        const ts = (body.ts ?? '').trim();
        const text = (body.text ?? '').trim();
        if (!channel || !ts) throw new BadRequestException('channel and ts are required');
        if (!text) throw new BadRequestException('A reply needs some text');
        try {
            const sent = await new SlackClient(ctx.fetch).reply(token, channel, ts, text);
            return { ok: true, ts: sent.ts, channel, threadTs: ts };
        } catch (error) {
            if (error instanceof SlackError) throw new BadRequestException(error.message);
            throw new BadGatewayException('Could not reply in that Slack thread');
        }
    }
}
