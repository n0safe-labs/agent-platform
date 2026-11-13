import { BadRequestException, Controller, ForbiddenException, Get, Param, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { EnvService } from '@/config/env/env.module';
import { AllowViewerWrite, Public } from '@/core/auth/decorators';
import { currentPrincipal } from '@/core/auth/principal';
import { ExtensionsService } from './extensions.service';
import { secretFrom, signFrameToken, verifyFrameToken } from './platform-token';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9_.-]{1,80}$/;

/** The API does not parse bodies outside oRPC: read a small JSON body by hand (max 4 KB). */
async function readSmallBody(request: Request): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buffer.length;
        if (size > 4096) throw new BadRequestException('Body too large');
        chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString('utf8').trim();
}

/**
 * Extension panels in a sandboxed frame. A browser frame cannot send the dashboard's bearer header (and the session cookie
 * is not reliably sent to a sandboxed frame), so the dashboard first asks for a short-lived signed URL (normal auth), and the
 * frame route accepts ONLY that token: a 60-second HMAC binding the extension, the panel, the viewer (name and role) and the job.
 */
@Controller('extensions')
export class PanelsController {
    private readonly secret: Buffer;

    constructor(
        private readonly extensions: ExtensionsService,
        private readonly env: EnvService,
    ) {
        this.secret = secretFrom(this.env.get('AGENT_ENCRYPTION_KEY'), 'extension-frame-token');
    }

    private apiBase(): string {
        return (this.env.get('AUTH_BASE_URL') || `http://localhost:${this.env.get('API_PORT')}`).replace(/\/+$/, '');
    }

    /** Normal dashboard auth (any signed-in user, viewers included): returns the URL to put in the frame (`POST .../frame-url?jobId=<uuid>`, no body: the API does not parse bodies outside oRPC). */
    @AllowViewerWrite()
    @Post(':id/panels/:panelId/frame-url')
    async frameUrl(@Param('id') id: string, @Param('panelId') panelId: string, @Req() request: Request, @Query('jobId') jobIdParam?: string): Promise<{ url: string }> {
        const principal = currentPrincipal();
        if (!principal) throw new UnauthorizedException('Authentication required');
        if (!SAFE_ID.test(id) || !SAFE_ID.test(panelId)) throw new BadRequestException('Invalid panel');
        let fromBody: unknown;
        try {
            const raw = await readSmallBody(request);
            fromBody = raw ? (JSON.parse(raw) as { jobId?: unknown }).jobId : undefined;
        } catch {
            throw new BadRequestException('Invalid JSON body');
        }
        const candidate = typeof fromBody === 'string' && fromBody ? fromBody : jobIdParam;
        const jobId = typeof candidate === 'string' && candidate ? candidate : undefined;
        if (jobId && !UUID.test(jobId)) throw new BadRequestException('Invalid job id');
        const plugin = this.extensions.require(id);
        if (!(await this.extensions.panels()).some((panel) => panel.extensionId === plugin.manifest.id && panel.id === panelId)) throw new ForbiddenException('This panel is not available');
        const token = signFrameToken(this.secret, { pluginId: id, panelId, viewer: `${principal.role}:${principal.login}`, jobId });
        const query = new URLSearchParams({ t: token, v: principal.login, r: principal.role });
        if (jobId) query.set('jobId', jobId);
        return { url: `${this.apiBase()}/extensions/${encodeURIComponent(id)}/panels/${encodeURIComponent(panelId)}/frame?${query.toString()}` };
    }

    /** Public route: the signed token is the only credential it accepts. */
    @Public()
    @Get(':id/panels/:panelId/frame')
    async frame(
        @Param('id') id: string,
        @Param('panelId') panelId: string,
        @Query() query: Record<string, string | undefined>,
        @Res() response: Response,
    ): Promise<void> {
        const { t, v, r, jobId } = query;
        if (!t || !v || (r !== 'admin' && r !== 'viewer') || !verifyFrameToken(this.secret, t, { pluginId: id, panelId, viewer: `${r}:${v}`, jobId })) {
            throw new UnauthorizedException('The panel link is invalid or expired: reload the page');
        }
        const extra: Record<string, string> = {};
        for (const [key, value] of Object.entries(query)) if (!['t', 'v', 'r', 'jobId'].includes(key) && typeof value === 'string') extra[key] = value.slice(0, 500);
        const html = await this.extensions.renderPanel(id, panelId, { path: '/', query: extra, viewer: { name: v, role: r }, ...(jobId ? { jobId } : {}) });
        const web = this.env.get('WEB_URL').replace(/\/+$/, '');
        response.set({
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: https:; connect-src 'none'; frame-ancestors ${web}`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
        });
        response.status(200).send(html);
    }
}
