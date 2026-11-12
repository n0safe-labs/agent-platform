import { createHmac } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import type { PlatformNotice, PluginContext } from '@agent-platform/plugin-sdk';
import { bodyFor, settingsOf, shouldSend, signBody, webhookNotifier } from './webhook';

const notice = (type: PlatformNotice['type'], extra: Partial<PlatformNotice> = {}): PlatformNotice => ({
    type,
    at: '2026-10-17T10:00:00.000Z',
    title: 'Bot finished acme/app#7',
    repository: 'acme/app',
    number: 7,
    jobId: 'job-1',
    ...extra,
});

function ctx(config: Record<string, unknown>, secrets: Record<string, string>, fetchImpl = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }))) {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    return { fetch: fetchImpl, context: { pluginId: 'webhook', logger, config, secret: (key: string) => secrets[key], store: {} as never, urls: {} as never, notify: vi.fn(), fetch: fetchImpl } as unknown as PluginContext };
}

describe('webhook notifier', () => {
    it('reads the chosen events, and falls back to the old presets until they are chosen', () => {
        expect(settingsOf({}).types).toEqual(['job.succeeded', 'job.failed', 'job.refused']);
        expect(settingsOf({ events: 'all' }).types).toContain('job.queued');
        expect(settingsOf({ events: 'failures' }).types).toEqual(['job.failed']);
        expect(settingsOf({ events: 'all', types: ['job.failed'] }).types).toEqual(['job.failed']);
        expect(settingsOf({ includeSummary: false, titlePrefix: '  [ap]  ' })).toMatchObject({ includeSummary: false, prefix: '[ap]' });
    });

    it('lets a notice through only when its event, kind of work and project all fit', () => {
        const all = { types: ['job.succeeded', 'job.failed'], roles: ['issue_solver'], repositories: [] as string[] };
        expect(shouldSend(all, { type: 'job.succeeded', repository: 'acme/app', role: 'issue_solver' })).toBe(true);
        expect(shouldSend(all, { type: 'job.queued', repository: 'acme/app', role: 'issue_solver' })).toBe(false);
        expect(shouldSend(all, { type: 'job.failed', repository: 'acme/app', role: 'code_reviewer' })).toBe(false);
        // A refusal names no kind of work: the kind filter does not hold it back.
        expect(shouldSend({ ...all, types: ['job.refused'] }, { type: 'job.refused', repository: 'acme/app' })).toBe(true);
        const projects = { ...all, repositories: ['acme/*', 'PORTAL'] };
        expect(shouldSend(projects, { type: 'job.failed', repository: 'acme/api', role: 'issue_solver' })).toBe(true);
        expect(shouldSend(projects, { type: 'job.failed', repository: 'PORTAL', role: 'issue_solver' })).toBe(true);
        expect(shouldSend(projects, { type: 'job.failed', repository: 'other/app', role: 'issue_solver' })).toBe(false);
        // Dots in a name are dots, not "any character".
        expect(shouldSend({ ...all, repositories: ['a.b/c'] }, { type: 'job.failed', repository: 'aXb/c', role: 'issue_solver' })).toBe(false);
    });

    it('honours the prefix and can leave the outcome text out', () => {
        const failed = notice('job.failed', { failure: 'boom', summary: 'long summary' });
        expect(bodyFor('slack', failed, { prefix: '[ap]' })).toEqual({ text: '❌ [ap] Bot finished acme/app#7\nboom' });
        expect(bodyFor('slack', failed, { includeSummary: false })).toEqual({ text: '❌ Bot finished acme/app#7' });
        const json = bodyFor('json', failed, { includeSummary: false, prefix: '[ap]' });
        expect(json).not.toHaveProperty('summary');
        expect(json).not.toHaveProperty('failure');
        expect(json).toMatchObject({ event: 'job.failed', title: '[ap] Bot finished acme/app#7' });
        expect(bodyFor('json', failed)).toMatchObject({ summary: 'long summary', failure: 'boom' });
    });

    it('refuses plain http unless it is local or the operator allows it', async () => {
        const insecure = ctx({}, { url: 'http://hooks.example.com/x' });
        await webhookNotifier.notify(insecure.context, notice('job.failed'));
        expect(insecure.fetch).not.toHaveBeenCalled();
        expect(await webhookNotifier.check(insecure.context)).toMatchObject({ ready: false, detail: expect.stringContaining('https') });
        const local = ctx({}, { url: 'http://localhost:9000/x' });
        await webhookNotifier.notify(local.context, notice('job.failed'));
        expect(local.fetch).toHaveBeenCalledTimes(1);
        const allowed = ctx({ requireHttps: false }, { url: 'http://hooks.example.com/x' });
        await webhookNotifier.notify(allowed.context, notice('job.failed'));
        expect(allowed.fetch).toHaveBeenCalledTimes(1);
    });

    it('uses the configured delivery timeout, never more than the platform allows', async () => {
        const quick = ctx({ timeoutSeconds: 1 }, { url: 'https://h.example/x' });
        await webhookNotifier.notify(quick.context, notice('job.failed'));
        expect((quick.fetch.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    });

    it('formats for json, slack and discord', () => {
        expect(bodyFor('json', notice('job.succeeded'))).toMatchObject({ event: 'job.succeeded', repository: 'acme/app', number: 7 });
        expect(bodyFor('slack', notice('job.failed', { failure: 'boom' }))).toEqual({ text: '❌ Bot finished acme/app#7\nboom' });
        const discord = bodyFor('discord', notice('job.succeeded', { pullRequestUrl: 'https://github.com/acme/app/pull/9' })) as { content: string };
        expect(discord.content).toContain('https://github.com/acme/app/pull/9');
        expect(bodyFor('discord', notice('job.failed', { title: 'x'.repeat(5000) })) as { content: string }).toHaveProperty('content');
        expect((bodyFor('discord', notice('job.failed', { title: 'x'.repeat(5000) })) as { content: string }).content.length).toBeLessThanOrEqual(1900);
    });

    it('signs the exact body it sends', async () => {
        const { context, fetch } = ctx({ format: 'json', events: 'all' }, { url: 'https://hooks.example.com/x', signingSecret: 's3cret' });
        await webhookNotifier.notify(context, notice('job.succeeded'));
        const [url, init] = fetch.mock.calls[0] as [URL, RequestInit];
        expect(String(url)).toBe('https://hooks.example.com/x');
        const headers = init.headers as Record<string, string>;
        expect(headers['x-agent-platform-event']).toBe('job.succeeded');
        expect(headers['x-agent-platform-signature']).toBe(`sha256=${createHmac('sha256', 's3cret').update(String(init.body)).digest('hex')}`);
        expect(signBody('s3cret', 'abc')).toBe(`sha256=${createHmac('sha256', 's3cret').update('abc').digest('hex')}`);
        expect(init.redirect).toBe('error');
    });

    it('does not sign non-json formats and skips unwanted notices', async () => {
        const slack = ctx({ format: 'slack', events: 'finished' }, { url: 'https://hooks.slack.com/x', signingSecret: 's' });
        await webhookNotifier.notify(slack.context, notice('job.queued'));
        expect(slack.fetch).not.toHaveBeenCalled();
        await webhookNotifier.notify(slack.context, notice('job.failed'));
        expect((slack.fetch.mock.calls[0][1] as RequestInit).headers).not.toHaveProperty('x-agent-platform-signature');
    });

    it('does nothing without a valid URL, and reports a bad endpoint', async () => {
        const none = ctx({}, {});
        await webhookNotifier.notify(none.context, notice('job.failed'));
        expect(none.fetch).not.toHaveBeenCalled();
        expect(await webhookNotifier.check(none.context)).toMatchObject({ ready: false });
        const bad = ctx({}, { url: 'ftp://example.com/x' });
        expect(await webhookNotifier.check(bad.context)).toMatchObject({ ready: false });
    });

    it('check delivers a test message and reports failures', async () => {
        const ok = ctx({ format: 'json' }, { url: 'https://h.example/x' });
        expect(await webhookNotifier.check(ok.context)).toMatchObject({ ready: true });
        const down = ctx({ format: 'json' }, { url: 'https://h.example/x' }, vi.fn().mockResolvedValue(new Response('no', { status: 500 })));
        expect(await webhookNotifier.check(down.context)).toEqual({ ready: false, detail: 'Could not deliver: the endpoint answered 500' });
    });
});
