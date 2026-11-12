import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { attachJobEventStream, resolveCursor } from '../utils/event-stream';

/**
 * Server-Sent Events streams. The dashboard is event driven: commands and reads
 * go through oRPC, live updates arrive here.
 *
 * Authenticated by the session cookie (EventSource is opened with credentials) or a Bearer API
 * token. Tokens are never accepted in the URL.
 */
@Controller('agent-jobs')
export class AgentJobsEventsController {
    constructor(private readonly events: AgentJobEventsService) {}

    @Get('events/stream')
    async streamJob(
        @Req() request: Request,
        @Res() response: Response,
        @Query('jobId') jobId: string,
        @Query('afterSeq') afterSeq?: string,
    ) {
        if (!jobId) {
            return response.status(400).json({ error: 'jobId is required' });
        }
        openStream(response);

        // Resumable: `afterSeq` or the standard Last-Event-ID header sent by EventSource on reconnect.
        const after = resolveCursor(afterSeq, request.headers['last-event-id']);
        let closed = false;
        const ping = setInterval(() => response.write(': ping\n\n'), 15000);
        let unsubscribe: (() => void) | undefined;
        request.on('close', () => {
            closed = true;
            clearInterval(ping);
            unsubscribe?.();
        });

        try {
            unsubscribe = await attachJobEventStream({
                source: this.events,
                jobId,
                afterSeq: after,
                write: (event) => !closed && writeEvent(response, 'job-event', event, event.seq),
            });
            if (closed) unsubscribe();
        } catch {
            clearInterval(ping);
            response.end();
        }
    }
}

@Controller('agent-events')
export class AgentEventsController {
    constructor(private readonly events: AgentJobEventsService) {}

    @Get('stream')
    async streamAll(@Req() request: Request, @Res() response: Response, @Query('jobId') jobId?: string) {
        openStream(response);

        const unsubscribe = this.events.subscribeAll((update) => {
            if (jobId && update.jobId !== jobId) return;
            writeEvent(response, 'job-event', { jobId: update.jobId, ...update.event });
        });
        const ping = setInterval(() => response.write(': ping\n\n'), 15000);
        request.on('close', () => {
            clearInterval(ping);
            unsubscribe();
        });
    }
}

function openStream(response: Response): void {
    response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    response.flushHeaders?.();
}

function writeEvent(response: Response, event: string, data: unknown, id?: number): void {
    // `id:` makes native EventSource resume with Last-Event-ID after a dropped connection.
    response.write(`${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
