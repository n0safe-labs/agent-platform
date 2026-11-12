import 'reflect-metadata';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebhookAuthError, WebhookFormatError } from '@agent-platform/plugin-sdk';
import { AuthService } from '@/core/auth/auth.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { AgentTriggerService } from '../services/agent-trigger.service';
import { PluginRoutesController } from './plugin-routes.controller';

// The real controller on a real HTTP server: routing (wildcards, params), cookies, redirects and status codes are the
// parts a unit test of the plugin alone cannot see.
const handleHttp = vi.fn();
const handleWebhook = vi.fn();
const handleHostEvent = vi.fn();
const recordRefused = vi.fn();
const onAppConnected = vi.fn();
const plugin = { manifest: { id: 'test', kind: 'platform', provides: ['work-source'] }, handleHttp, workSource: { handleWebhook } };
/** A platform that only hosts code: it has browser routes but nothing to announce. */
const codeOnly = { manifest: { id: 'gitonly', kind: 'platform', provides: ['code-host'] }, handleHttp, codeHost: {} };
const provider = { manifest: { id: 'prov', kind: 'agent-provider' } };
let enabled = true;

const registry = {
    get: (id: string) =>
        id === 'test' || id === 'github'
            ? { plugin: { ...plugin, manifest: { ...plugin.manifest, id } } }
            : id === 'gitonly'
              ? { plugin: codeOnly }
              : id === 'prov'
                ? { plugin: provider }
                : undefined,
    isEnabled: async () => enabled,
    context: async () => ({ logger: { error() {}, info() {}, warn() {}, debug() {} } }),
};

// esbuild (vitest) does not emit constructor metadata, which Nest uses for injection by type: declare it here.
Reflect.defineMetadata('design:paramtypes', [PluginRegistry, AgentTriggerService, AuthService], PluginRoutesController);

@Module({
    controllers: [PluginRoutesController],
    providers: [
        { provide: PluginRegistry, useValue: registry },
        { provide: AgentTriggerService, useValue: { handleHostEvent, recordRefused } },
        { provide: AuthService, useValue: { secureCookies: () => false, onAppConnected } },
    ],
})
class TestModule {}

let app: INestApplication;
let base: string;

beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false, bodyParser: false });
    await app.listen(0);
    base = (await app.getUrl()).replace('[::1]', 'localhost');
});
afterAll(async () => app.close());
beforeEach(() => {
    vi.clearAllMocks();
    enabled = true;
});

describe('GET /plugins/:id/*', () => {
    it('hands the plugin the sub-path, the query and (no) principal', async () => {
        handleHttp.mockResolvedValue({ type: 'json', body: { ok: true } });
        const response = await fetch(`${base}/plugins/test/manifest/callback?code=c&state=s`);
        expect(response.status).toBe(200);
        expect(handleHttp).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'GET', path: 'manifest/callback', query: { code: 'c', state: 's' }, principal: null }));
    });

    it('supports deeper paths', async () => {
        handleHttp.mockResolvedValue({ type: 'json', body: {} });
        await fetch(`${base}/plugins/test/a/b/c`);
        expect(handleHttp).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ path: 'a/b/c' }));
    });

    it('turns a redirect into a 302 with cookies set and cleared', async () => {
        handleHttp.mockResolvedValue({ type: 'redirect', location: 'http://dash/bot?x=1', cookies: [{ name: 'state', value: 'abc', maxAgeSeconds: 60 }], clearCookies: ['old'] });
        const response = await fetch(`${base}/plugins/test/start`, { redirect: 'manual' });
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe('http://dash/bot?x=1');
        const cookies = response.headers.getSetCookie().join('\n');
        expect(cookies).toMatch(/state=abc;.*HttpOnly.*SameSite=Lax/i);
        expect(cookies).toMatch(/old=;/);
    });

    it('retires the setup session when a plugin reports the bot was registered', async () => {
        handleHttp.mockResolvedValue({ type: 'redirect', location: 'http://dash/bot', registered: { ownerLogin: 'owner' } });
        await fetch(`${base}/plugins/test/done`, { redirect: 'manual' });
        expect(onAppConnected).toHaveBeenCalledWith('test', 'owner');
    });

    it('answers text and custom statuses', async () => {
        handleHttp.mockResolvedValue({ type: 'text', status: 403, body: 'nope' });
        const response = await fetch(`${base}/plugins/test/x`);
        expect(response.status).toBe(403);
        expect(await response.text()).toBe('nope');
    });

    it('a plugin crash is a generic 500, never its message', async () => {
        handleHttp.mockRejectedValue(new Error('secret detail ghp_abc'));
        const response = await fetch(`${base}/plugins/test/x`);
        expect(response.status).toBe(500);
        expect(await response.text()).not.toContain('ghp_abc');
    });

    it('404 for unknown, disabled or non-platform plugins', async () => {
        expect((await fetch(`${base}/plugins/nope/x`)).status).toBe(404);
        expect((await fetch(`${base}/plugins/prov/x`)).status).toBe(404);
        enabled = false;
        expect((await fetch(`${base}/plugins/test/x`)).status).toBe(404);
        expect(handleHttp).not.toHaveBeenCalled();
    });
});

describe('POST /webhooks/:id', () => {
    const deliver = (path = '/webhooks/test', body = '{"a":1}') =>
        fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test': 'yes' }, body });

    it('passes headers and the exact raw body to the plugin and answers 202 with the first outcome', async () => {
        handleWebhook.mockResolvedValue([{ type: 'ignored', deliveryId: 'd', reason: 'r' }]);
        handleHostEvent.mockResolvedValue({ status: 'ignored', reason: 'r' });
        const response = await deliver();
        expect(response.status).toBe(202);
        expect(await response.json()).toMatchObject({ accepted: true, status: 'ignored' });
        expect(handleWebhook).toHaveBeenCalledWith(expect.anything(), { headers: expect.objectContaining({ 'x-test': 'yes' }), rawBody: '{"a":1}', query: {} });
    });

    it('passes the query string (some platforms authenticate with a token in it) and names the platform to the trigger service', async () => {
        handleWebhook.mockResolvedValue([{ type: 'ignored', deliveryId: 'd', reason: 'r' }]);
        handleHostEvent.mockResolvedValue({ status: 'ignored', reason: 'r' });
        await deliver('/webhooks/test?token=abc&x=1');
        expect(handleWebhook).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ query: { token: 'abc', x: '1' } }));
        // The route knows which platform the delivery arrived on; the plugin never has to say.
        expect(handleHostEvent).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'd' }), 'test');
    });

    it('feeds every event the plugin produced to the trigger service', async () => {
        handleWebhook.mockResolvedValue([{ type: 'ignored', deliveryId: '1', reason: 'a' }, { type: 'ignored', deliveryId: '2', reason: 'b' }]);
        handleHostEvent.mockResolvedValue({ status: 'ignored', reason: 'x' });
        await deliver();
        expect(handleHostEvent).toHaveBeenCalledTimes(2);
    });

    it('maps signature failures to 401 and malformed deliveries to 400', async () => {
        handleWebhook.mockRejectedValueOnce(new WebhookAuthError());
        expect((await deliver()).status).toBe(401);
        handleWebhook.mockRejectedValueOnce(new WebhookFormatError('bad'));
        expect((await deliver()).status).toBe(400);
        expect(handleHostEvent).not.toHaveBeenCalled();
        // Both are written to the ledger, so a wrong secret shows up on the dashboard instead of silence.
        expect(recordRefused).toHaveBeenCalledTimes(2);
        expect(recordRefused).toHaveBeenCalledWith('test', expect.objectContaining({ rawBody: '{"a":1}' }));
    });

    it('keeps the legacy GitHub URL working', async () => {
        handleWebhook.mockResolvedValue([]);
        const response = await deliver('/webhooks/agent');
        expect(response.status).toBe(202);
        expect(handleWebhook).toHaveBeenCalledTimes(1);
    });

    it('404 for a plugin that is not a platform, and for a platform that is only a code host', async () => {
        expect((await deliver('/webhooks/prov')).status).toBe(404);
        expect((await deliver('/webhooks/gitonly')).status).toBe(404);
        expect(handleWebhook).not.toHaveBeenCalled();
    });

    it('a code-only platform still has its browser routes', async () => {
        handleHttp.mockResolvedValue({ type: 'json', body: { ok: true } });
        expect((await fetch(`${base}/plugins/gitonly/anything`)).status).toBe(200);
    });
});
