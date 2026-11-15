import { once } from 'events';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { AgentHostClient } from './ahp-client';
import { AgentSessionService } from '../services/agent-session.service';

/**
 * Deterministic mock AHP host. It implements the documented wire protocol
 * (initialize / subscribe / createSession / dispatchAction + pushed actions) so
 * the client and session service are tested without any model credentials.
 */
interface MockHostOptions {
    /** Connection token required as `?tkn=` (the real host rejects anything else with 403). */
    token?: string;
    /** Whether the provider declares required protected-resource auth (like real `copilotcli`). */
    requireAuth?: boolean;
    /** lifecycle reported in the createSession snapshot. */
    snapshotLifecycle?: 'creating' | 'ready';
    /** Listen on a fixed port (to simulate a host that starts late). */
    port?: number;
    /** Simulate the worker dying as soon as a turn starts. */
    dieOnTurn?: boolean;
}

async function startMockHost(mode: 'ready' | 'creationFailed' = 'ready', options: MockHostOptions = {}) {
    const wss = new WebSocketServer({
        port: options.port ?? 0,
        verifyClient: (info, done) => {
            if (!options.token) return done(true);
            const tkn = new URL(info.req.url ?? '/', 'ws://x').searchParams.get('tkn');
            done(tkn === options.token, 403, 'Forbidden');
        },
    });
    await once(wss, 'listening');
    let authenticated = false;
    const port = (wss.address() as AddressInfo).port;
    const received: Array<Record<string, any>> = [];
    const chatUri = 'ahp-chat:/mock-chat';

    wss.on('connection', (socket) => {
        socket.on('message', (data) => {
            const message = JSON.parse(data.toString());
            received.push(message);

            if (message.method === 'initialize') {
                socket.send(
                    JSON.stringify({
                        jsonrpc: '2.0',
                        id: message.id,
                        result: { protocolVersion: '1.0.0', serverSeq: 1, snapshots: [] },
                    }),
                );
                return;
            }

            if (message.method === 'subscribe') {
                const channel: string = message.params.channel;
                const state = channel.startsWith('ahp-session')
                    ? {
                          lifecycle: options.snapshotLifecycle ?? 'creating',
                          defaultChat: chatUri,
                          chats: [{ resource: chatUri }],
                      }
                    : channel === 'ahp-root://'
                      ? {
                            agents: [
                                {
                                    provider: 'copilotcli',
                                    displayName: 'Copilot',
                                    protectedResources: [
                                        {
                                            resource: 'https://api.github.com',
                                            resource_name: 'GitHub Copilot',
                                            required: options.requireAuth ?? false,
                                        },
                                    ],
                                },
                                { provider: 'claude', displayName: 'Claude', protectedResources: [] },
                            ],
                        }
                      : {};
                socket.send(
                    JSON.stringify({
                        jsonrpc: '2.0',
                        id: message.id,
                        result: { snapshot: { resource: channel, state, fromSeq: 1 } },
                    }),
                );
                if (channel.startsWith('ahp-session') && (options.snapshotLifecycle ?? 'creating') === 'creating') {
                    setTimeout(() => {
                        const action =
                            mode === 'ready'
                                ? { type: 'session/ready', state: { defaultChat: chatUri, chats: [{ id: 'mock-chat' }] } }
                                : { type: 'session/creationFailed', error: 'provider auth failed' };
                        socket.send(JSON.stringify({ method: 'action', params: { channel, action, serverSeq: 2 } }));
                    }, 20);
                }
                return;
            }

            if (message.method === 'authenticate') {
                authenticated = message.params.token === 'good-token';
                socket.send(
                    authenticated
                        ? JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} })
                        : JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32007, message: 'invalid token' } }),
                );
                return;
            }

            if (message.method === 'createSession') {
                socket.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: null }));
                return;
            }

            if (message.method === 'dispatchAction') {
                const { channel, action } = message.params;
                if (action.type === 'chat/turnStarted' && options.dieOnTurn) {
                    for (const client of wss.clients) client.terminate();
                    wss.close();
                    return;
                }
                if (action.type === 'chat/turnStarted') {
                    const emit = (type: string, extra: Record<string, unknown>, delay: number) =>
                        setTimeout(() => {
                            socket.send(
                                JSON.stringify({
                                    method: 'action',
                                    params: { channel, action: { type, turnId: action.turnId, ...extra }, serverSeq: 3 },
                                }),
                            );
                        }, delay);
                    emit('chat/delta', { content: 'hello ' }, 10);
                    emit('chat/delta', { content: 'world' }, 20);
                    emit('chat/turnComplete', {}, 30);
                }
            }
        });
    });

    return {
        url: `ws://127.0.0.1:${port}`,
        received,
        isAuthenticated: () => authenticated,
        chatUri,
        close: () => wss.close(),
    };
}

const openHosts: Array<{ close: () => void }> = [];
afterEach(() => {
    while (openHosts.length) openHosts.pop()?.close();
});

describe('AgentHostClient', () => {
    it('completes the handshake and reports the negotiated protocol version', async () => {
        const host = await startMockHost();
        openHosts.push(host);
        const client = new AgentHostClient({ url: host.url });

        const init = await client.connect();
        expect(init.protocolVersion).toBe('1.0.0');

        const root = await client.subscribe('ahp-root://');
        expect(root.state).toMatchObject({ agents: [{ provider: 'copilotcli' }, { provider: 'claude' }] });

        await client.createSession('ahp-session:/x', 'copilotcli', ['file:///workspace']);
        const create = host.received.find((m) => m.method === 'createSession');
        expect(create?.params).toMatchObject({ provider: 'copilotcli', workingDirectories: ['file:///workspace'] });

        client.close();
    });

    it('receives a pushed action after sending a turn', async () => {
        const host = await startMockHost();
        openHosts.push(host);
        const client = new AgentHostClient({ url: host.url });
        await client.connect();

        const seen: string[] = [];
        client.onAction((envelope) => seen.push(envelope.action.type));
        client.sendTurn('ahp-chat:/mock-chat', 'do the thing');

        const complete = await client.waitForAction((e) => e.action.type === 'chat/turnComplete', 5000);
        expect(complete.channel).toBe('ahp-chat:/mock-chat');
        expect(seen).toContain('chat/delta');
        client.close();
    });
});

describe('AgentSessionService', () => {
    it('waits for session/ready, subscribes to the chat and completes a turn', async () => {
        const host = await startMockHost('ready');
        openHosts.push(host);
        const service = new AgentSessionService();
        const events: string[] = [];

        const result = await service.runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'fix the issue',
            timeoutMs: 5000,
            handlers: {
                onEvent: (event) => {
                    events.push(event.type);
                },
            },
        });

        expect(result.status).toBe('completed');
        expect(result.chatUri).toBe(host.chatUri);
        expect(result.summary).toBe('hello world');
        expect(events).toContain('session.ready');
        expect(events).toContain('turn.completed');
    });

    it('reports a failed session when the host signals creationFailed', async () => {
        const host = await startMockHost('creationFailed');
        openHosts.push(host);
        const service = new AgentSessionService();

        const result = await service.runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            handlers: { onEvent: () => undefined },
        });

        expect(result.status).toBe('failed');
        expect(result.error).toContain('provider auth failed');
    });

    it('accepts the legacy "copilot" provider name as an alias of copilotcli and says so', async () => {
        const host = await startMockHost('ready');
        openHosts.push(host);
        const events: string[] = [];
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'copilot',
            prompt: 'x',
            timeoutMs: 5000,
            handlers: { onEvent: (e) => void events.push(e.type) },
        });
        expect(result.status).toBe('completed');
        expect(events).toContain('session.provider_alias');
    });

    it('fails fast with the real cause when the provider is not offered by the host', async () => {
        const host = await startMockHost('ready');
        openHosts.push(host);
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'nonexistent',
            prompt: 'x',
            timeoutMs: 5000,
            handlers: { onEvent: () => undefined },
        });
        expect(result.status).toBe('failed');
        expect(result.error).toContain('not offered by the agent host');
        expect(result.error).toContain('copilotcli, claude');
        expect(host.received.some((m) => m.method === 'createSession')).toBe(false);
    });

    it('fails fast, without creating a session, when required provider auth has no credential', async () => {
        const host = await startMockHost('ready', { requireAuth: true });
        openHosts.push(host);
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            handlers: { onEvent: () => undefined },
        });
        expect(result.status).toBe('failed');
        expect(result.error).toContain('requires authentication for GitHub Copilot');
        expect(host.received.some((m) => m.method === 'createSession')).toBe(false);
    });

    it('authenticates with controller-held credentials over AHP and never emits them', async () => {
        const host = await startMockHost('ready', { requireAuth: true });
        openHosts.push(host);
        const events: string[] = [];
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            credentials: { 'https://api.github.com': 'good-token' },
            handlers: { onEvent: (e) => void events.push(JSON.stringify(e)) },
        });
        expect(result.status).toBe('completed');
        expect(host.isAuthenticated()).toBe(true);
        expect(events.join('\n')).not.toContain('good-token');
    });

    it('does not hang when the session snapshot is already ready (no action will follow)', async () => {
        const host = await startMockHost('ready', { snapshotLifecycle: 'ready' });
        openHosts.push(host);
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            readyTimeoutMs: 1000,
            handlers: { onEvent: () => undefined },
        });
        expect(result.status).toBe('completed');
    });

    it('reports a precise diagnostic when the session never becomes ready', async () => {
        const host = await startMockHost('ready', { snapshotLifecycle: 'creating' });
        // Sabotage: drop the pushed ready action by closing before it is sent is flaky; instead use a tiny timeout.
        openHosts.push(host);
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            readyTimeoutMs: 1,
            handlers: { onEvent: () => undefined },
        });
        expect(result.status).toBe('failed');
        expect(result.error).toContain('did not become ready');
    });
});

describe('connection token handling', () => {
    it('sends the token as the `tkn` query parameter (a Bearer header is rejected by the real host)', async () => {
        const host = await startMockHost('ready', { token: 's3cret-token-value' });
        openHosts.push(host);
        const client = new AgentHostClient({ url: host.url, token: 's3cret-token-value' });
        const init = await client.connect();
        expect(init.protocolVersion).toBe('1.0.0');
        client.close();
    });

    it('is refused without or with a wrong token, and the error never contains the token', async () => {
        const host = await startMockHost('ready', { token: 's3cret-token-value' });
        openHosts.push(host);
        for (const token of [undefined, 'wrong-token-value-123']) {
            const client = new AgentHostClient({ url: host.url, token });
            const error = await client.connect().then(
                () => null,
                (e: Error) => e,
            );
            expect(error).toBeTruthy();
            expect(String(error?.message)).not.toContain('s3cret-token-value');
            expect(String(error?.message)).not.toContain('wrong-token-value-123');
        }
    });
});

describe('worker start-up race', () => {
    async function freePort(): Promise<number> {
        const probe = new WebSocketServer({ port: 0 });
        await once(probe, 'listening');
        const port = (probe.address() as AddressInfo).port;
        await new Promise((resolve) => probe.close(resolve));
        return port;
    }

    it('waits for a host that starts after the controller first tries to connect', async () => {
        const port = await freePort();
        const service = new AgentSessionService();
        const pending = service.runSession({
            hostUrl: `ws://127.0.0.1:${port}`,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            hostStartTimeoutMs: 5000,
            handlers: { onEvent: () => undefined },
        });
        await new Promise((resolve) => setTimeout(resolve, 600));
        openHosts.push(await startMockHost('ready', { port }));
        const result = await pending;
        expect(result.error ?? '').toBe('');
        expect(result.status).toBe('completed');
    });

    it('gives up with a clear error when the host never appears', async () => {
        const port = await freePort();
        const result = await new AgentSessionService().runSession({
            hostUrl: `ws://127.0.0.1:${port}?x=1`,
            token: 'tok-should-not-leak-123',
            provider: 'copilotcli',
            prompt: 'x',
            hostStartTimeoutMs: 700,
            handlers: { onEvent: () => undefined },
        });
        expect(result.status).toBe('failed');
        expect(result.error).toContain('Failed to connect to agent host');
        expect(result.error).not.toContain('tok-should-not-leak-123');
    });

    it('keeps retrying when the PORT number contains 40x digits (regression: it was misread as an HTTP 401)', async () => {
        let port = 0;
        for (let candidate = 40100; candidate < 40200 && !port; candidate += 1) {
            const probe = new WebSocketServer({ port: candidate });
            // `events.once(probe, 'listening')` would REJECT on the error event; resolve both outcomes instead so a busy
            // port (this range overlaps the OS's ephemeral ports) just means "try the next one".
            const ok = await new Promise<boolean>((resolve) => {
                probe.once('listening', () => resolve(true));
                probe.once('error', () => resolve(false));
            });
            if (ok) {
                await new Promise((resolve) => probe.close(resolve));
                port = candidate;
            }
        }
        expect(String(port)).toMatch(/401/);
        const pending = new AgentSessionService().runSession({
            hostUrl: `ws://127.0.0.1:${port}`,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            hostStartTimeoutMs: 5000,
            handlers: { onEvent: () => undefined },
        });
        await new Promise((resolve) => setTimeout(resolve, 600));
        openHosts.push(await startMockHost('ready', { port }));
        const result = await pending;
        expect(result.error ?? '').toBe('');
        expect(result.status).toBe('completed');
    });

    it('does not retry an authentication failure', async () => {
        const host = await startMockHost('ready', { token: 'right-token-000000' });
        openHosts.push(host);
        const started = Date.now();
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            token: 'wrong-token-000000',
            provider: 'copilotcli',
            prompt: 'x',
            hostStartTimeoutMs: 10_000,
            handlers: { onEvent: () => undefined },
        });
        expect(result.status).toBe('failed');
        expect(Date.now() - started).toBeLessThan(3000);
    });
});

describe('event ordering', () => {
    it('persists agent events strictly in arrival order, even with slow handlers, and drains before returning', async () => {
        const host = await startMockHost('ready');
        openHosts.push(host);
        const seen: Array<{ type: string; content?: string }> = [];
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 5000,
            handlers: {
                onEvent: async (event) => {
                    // Earlier events are slower: unserialized handling would reorder them.
                    if (event.type === 'turn.delta') await new Promise((r) => setTimeout(r, 40));
                    seen.push({ type: event.type, content: event.payload?.content as string | undefined });
                },
            },
        });
        expect(result.status).toBe('completed');
        const tail = seen.slice(seen.findIndex((e) => e.type === 'turn.started')).filter((e) => !['span', 'budget', 'call', 'retry', 'breaker'].includes(e.type));
        // Two quick deltas are coalesced into ONE batched event that still carries the full text.
        expect(tail.map((e) => e.type)).toEqual(['turn.started', 'turn.delta', 'turn.completed']);
        expect(tail[1].content).toBe('hello world');
    });
});

describe('host loss', () => {
    it('fails the session promptly with a clear reason when the host dies mid-turn (no hang until the turn timeout)', async () => {
        const host = await startMockHost('ready', { dieOnTurn: true });
        openHosts.push(host);
        const started = Date.now();
        const result = await new AgentSessionService().runSession({
            hostUrl: host.url,
            provider: 'copilotcli',
            prompt: 'x',
            timeoutMs: 60_000,
            handlers: { onEvent: () => undefined },
        });
        expect(result.status).toBe('failed');
        expect(result.error).toMatch(/Lost connection to the agent host/);
        expect(Date.now() - started).toBeLessThan(30_000);
    }, 40_000);

    it('exposes onLost for a client whose reconnect attempts are exhausted and for disabled reconnects', async () => {
        const host = await startMockHost('ready', { dieOnTurn: true });
        openHosts.push(host);
        const client = new AgentHostClient({ url: host.url, reconnect: { enabled: false } });
        await client.connect();
        const lost = new Promise<string>((resolve) => client.onLost(resolve));
        client.sendTurn('ahp-chat:/mock-chat', 'x');
        expect(await lost).toMatch(/Lost connection/);
    });

    it('does not report loss after an explicit close()', async () => {
        const host = await startMockHost('ready');
        openHosts.push(host);
        const client = new AgentHostClient({ url: host.url });
        await client.connect();
        let lost = false;
        client.onLost(() => (lost = true));
        client.close();
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(lost).toBe(false);
    });
});
