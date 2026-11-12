import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PlatformEventsService } from '@/core/events/platform-events.service';

/**
 * Live "something changed" notifications for the dashboard: installations and repositories (host webhooks),
 * the bot, plugins, policies, access requests. The payload is only a topic: the browser re-reads what it shows.
 * Same authentication as every other route (session cookie or Bearer token).
 */
@Controller('platform-events')
export class PlatformEventsController {
    constructor(private readonly events: PlatformEventsService) {}

    @Get('stream')
    stream(@Req() request: Request, @Res() response: Response) {
        response.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        response.flushHeaders?.();
        response.write(': connected\n\n');
        const unsubscribe = this.events.subscribe((event) => {
            response.write(`event: platform-event\ndata: ${JSON.stringify({ topic: event.topic, at: event.at })}\n\n`);
        });
        const ping = setInterval(() => response.write(': ping\n\n'), 15000);
        request.on('close', () => {
            clearInterval(ping);
            unsubscribe();
        });
    }
}
