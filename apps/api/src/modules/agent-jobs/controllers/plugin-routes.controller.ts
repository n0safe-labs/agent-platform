import { All, BadRequestException, Controller, HttpCode, NotFoundException, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { isPlatform, WebhookAuthError, WebhookFormatError, type PluginHttpRequest } from '@agent-platform/plugin-sdk';
import { AuthService } from '@/core/auth/auth.service';
import { parseCookies } from '@/core/auth/auth.middleware';
import { Public } from '@/core/auth/decorators';
import type { Principal } from '@/core/auth/principal';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentTriggerService } from '../services/agent-trigger.service';

async function readRawBody(request: Request & { rawBody?: Buffer }): Promise<string> {
    if (request.rawBody) return request.rawBody.toString('utf8');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * The public surface of platform plugins:
 *  - `POST /webhooks/:pluginId`  deliveries (the plugin verifies the signature; `/webhooks/agent` is the legacy GitHub URL);
 *  - `/plugins/:pluginId/*`      browser redirects the host or the operator follows (OAuth callbacks, post-install...).
 * Both are `@Public`: authenticity is the plugin's job (HMAC / one-time state), and the plugin is told who is calling.
 */
@Public()
@Controller()
export class PluginRoutesController {
    constructor(
        private readonly registry: PluginRegistry,
        private readonly triggers: AgentTriggerService,
        private readonly auth: AuthService,
    ) {}

    private async platformPlugin(id: string) {
        const entry = this.registry.get(id);
        if (!entry || !isPlatform(entry.plugin) || !(await this.registry.isEnabled(id))) throw new NotFoundException('Unknown platform');
        return { plugin: entry.plugin, ctx: await this.registry.context(id) };
    }

    @Post('webhooks/agent')
    @HttpCode(202)
    async legacyWebhook(@Req() request: Request & { rawBody?: Buffer }) {
        return await this.webhook('github', request);
    }

    @Post('webhooks/:pluginId')
    @HttpCode(202)
    async webhook(@Param('pluginId') pluginId: string, @Req() request: Request & { rawBody?: Buffer }) {
        const { plugin, ctx } = await this.platformPlugin(pluginId);
        // Only a source of work receives webhooks: a code-only platform has nothing to announce.
        if (!plugin.workSource) throw new NotFoundException('This platform does not receive webhooks');
        const headers: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(request.headers)) headers[name.toLowerCase()] = Array.isArray(value) ? value[0] : value;
        const query: Record<string, string> = {};
        for (const [key, value] of Object.entries(request.query)) if (typeof value === 'string') query[key] = value;

        const rawBody = await readRawBody(request);
        let events;
        try {
            events = await plugin.workSource.handleWebhook(ctx, { headers, rawBody, query });
        } catch (error) {
            // Real HTTP errors, so the host's delivery log shows the failure instead of a green 202; the ledger shows it too.
            if (error instanceof WebhookAuthError || error instanceof WebhookFormatError) {
                await this.triggers.recordRefused(pluginId, { headers, rawBody, reason: error.message });
            }
            if (error instanceof WebhookAuthError) throw new UnauthorizedException(error.message);
            if (error instanceof WebhookFormatError) throw new BadRequestException(error.message);
            throw error;
        }
        const outcomes = [];
        for (const event of events) outcomes.push(await this.triggers.handleHostEvent(event, pluginId));
        const first = outcomes[0] ?? { status: 'ignored', reason: 'no events' };
        return { accepted: true, ...first };
    }

    @All('plugins/:pluginId/*')
    async http(@Param('pluginId') pluginId: string, @Param('0') rawPath: string, @Req() request: Request & { principal?: Principal | null }, @Res() response: Response) {
        const { plugin, ctx } = await this.platformPlugin(pluginId);
        const path = rawPath.replace(/^\/+/, '');
        if (path.includes('..') || path.includes('//')) throw new BadRequestException('Invalid path');

        const query: Record<string, string> = {};
        for (const [key, value] of Object.entries(request.query)) if (typeof value === 'string') query[key] = value;
        const headers: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(request.headers)) headers[name.toLowerCase()] = Array.isArray(value) ? value[0] : value;
        const principal = request.principal ?? null;
        const pluginRequest: PluginHttpRequest = {
            method: request.method,
            path,
            query,
            headers,
            cookies: parseCookies(request.headers.cookie),
            principal: principal ? { login: principal.login, role: principal.role, kind: principal.kind } : null,
        };

        let result;
        try {
            result = await plugin.handleHttp(ctx, pluginRequest);
        } catch (error) {
            ctx.logger.error(`Route ${request.method} ${path} failed: ${sanitizeError(error)}`);
            return response.status(500).json({ message: 'Plugin route failed' });
        }

        const cookieOptions = (maxAgeSeconds: number) => ({ httpOnly: true, sameSite: 'lax' as const, secure: this.auth.secureCookies(), path: '/', maxAge: maxAgeSeconds * 1000 });
        if (result.type === 'redirect') {
            for (const cookie of result.cookies ?? []) response.cookie(cookie.name, cookie.value, cookieOptions(cookie.maxAgeSeconds));
            for (const name of result.clearCookies ?? []) response.clearCookie(name, { path: '/' });
            // The bot was just registered: retire the first-run setup session and promote the owner.
            if (result.registered) await this.auth.onAppConnected(pluginId, result.registered.ownerLogin);
            return response.redirect(result.location);
        }
        if (result.type === 'json') return response.status(result.status ?? 200).json(result.body);
        return response.status(result.status ?? 200).type('text/plain').send(result.body);
    }
}
