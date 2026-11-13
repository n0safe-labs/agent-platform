import { Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/core/auth/decorators';
import { bearerFrom } from '@/core/auth/auth.middleware';
import { MAX_BODY_BYTES } from './mcp-dispatch';
import { PlatformMcpService } from './platform-mcp.service';

/** Reads at most `limit` bytes of the body; null when it is larger. */
async function readLimited(request: Request, limit: number): Promise<string | null> {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buffer.length;
        if (size > limit) return null;
        chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * `POST /mcp/platform`: the MCP endpoint a worker's agent talks to. Not covered by the dashboard guard (`@Public`):
 * the bearer is a per-job signed token and it is the ONLY thing this route accepts; the token opens nothing else.
 */
@Public()
@Controller('mcp')
export class PlatformMcpController {
    constructor(private readonly platform: PlatformMcpService) {}

    @Post('platform')
    @HttpCode(200)
    async handle(@Req() request: Request, @Res() response: Response): Promise<void> {
        response.setHeader('Cache-Control', 'no-store');
        const job = await this.platform.authenticate(bearerFrom(request.headers.authorization));
        if (!job) {
            response.status(401).setHeader('WWW-Authenticate', 'Bearer').json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized' } });
            return;
        }
        const raw = await readLimited(request, MAX_BODY_BYTES);
        if (raw === null) {
            response.status(413).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body is larger than 64 KB' } });
            return;
        }
        let message: unknown;
        try {
            message = JSON.parse(raw);
        } catch {
            response.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            return;
        }
        const result = await this.platform.handle(job, message);
        if (result.body === undefined) {
            response.status(result.status).end();
            return;
        }
        response.status(result.status).json(result.body);
    }
}
