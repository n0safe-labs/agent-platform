import { WebSocket } from 'ws';
import { redactSecrets } from '../utils/redaction';
import type { AhpActionEnvelope, AhpInitializeResult, AhpSessionSnapshot } from './ahp.types';
import { AHP_ROOT_CHANNEL } from './ahp.types';

interface PendingRequest {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

export interface AgentHostClientOptions {
    /** WebSocket URL of the standalone agent host, e.g. ws://worker:8790. */
    url: string;
    /** Connection token issued by `code agent host` (never logged). */
    token?: string;
    clientId?: string;
    protocolVersions?: string[];
    requestTimeoutMs?: number;
    reconnect?: { enabled?: boolean; maxAttempts?: number; baseDelayMs?: number };
    logger?: (line: string) => void;
}

export class AhpError extends Error {
    constructor(
        message: string,
        readonly code?: number,
    ) {
        super(message);
        this.name = 'AhpError';
    }
}

/**
 * Minimal, adapter-isolated AHP client.
 *
 * It speaks the documented JSON-RPC wire protocol over a WebSocket. Keeping the
 * boundary here means job orchestration never depends on AHP framing, and the
 * transport can later be swapped for `@microsoft/agent-host-protocol`.
 */
export class AgentHostClient {
    /** Protocol versions this integration was written against. */
    static readonly PROTOCOL_VERSIONS = ['1.0.0'];
    static readonly TESTED_VERSION = '1.0.0';

    private ws?: WebSocket;
    private nextId = 1;
    private clientSeq = 0;
    private readonly pending = new Map<number, PendingRequest>();
    private readonly actionHandlers = new Set<(envelope: AhpActionEnvelope) => void>();
    private readonly resyncHandlers = new Set<(result: AhpInitializeResult) => void>();
    private readonly subscribed = new Set<string>();
    private initialized?: AhpInitializeResult;
    private manualClose = false;
    /** Set only by an explicit `close()` call: stops any reconnect loop for good. */
    private userClosed = false;
    private reconnecting = false;
    private lost = false;
    private readonly lostHandlers = new Set<(reason: string) => void>();

    constructor(private readonly options: AgentHostClientOptions) {}

    get protocolVersion(): string | undefined {
        return this.initialized?.protocolVersion;
    }

    get serverSeq(): number {
        return this.initialized?.serverSeq ?? 0;
    }

    /**
     * Called once when the connection is lost and cannot be recovered (reconnect
     * disabled or exhausted). Callers waiting on the host must fail instead of hanging.
     */
    onLost(handler: (reason: string) => void): () => void {
        this.lostHandlers.add(handler);
        if (this.lost) handler('agent host connection lost');
        return () => this.lostHandlers.delete(handler);
    }

    private markLost(reason: string): void {
        if (this.lost || this.userClosed) return;
        this.lost = true;
        for (const [, pending] of this.pending) {
            clearTimeout(pending.timer);
            pending.reject(new AhpError(reason));
        }
        this.pending.clear();
        for (const handler of this.lostHandlers) {
            try {
                handler(reason);
            } catch (error) {
                this.log(`lost handler failed: ${stringify(error)}`);
            }
        }
    }

    async connect(): Promise<AhpInitializeResult> {
        this.manualClose = false;
        let result: AhpInitializeResult;
        try {
            await this.openSocket();
            result = (await this.request('initialize', {
                channel: AHP_ROOT_CHANNEL,
                protocolVersions: this.options.protocolVersions ?? AgentHostClient.PROTOCOL_VERSIONS,
                clientId: this.options.clientId ?? `agent-platform-controller-${process.pid}`,
            })) as AhpInitializeResult;
        } catch (error) {
            // A failed connect must not leave a half-open socket behind (the reconnect loop,
            // if any, decides whether to try again).
            this.teardownSocket();
            throw error;
        }

        if (!result || typeof result.protocolVersion !== 'string') {
            this.teardownSocket();
            throw new AhpError('Agent host did not return a protocol version during initialize');
        }
        this.initialized = result;

        for (const channel of [...this.subscribed]) {
            try {
                await this.subscribe(channel);
            } catch (error) {
                this.log(`resubscribe failed for ${channel}: ${stringify(error)}`);
            }
        }
        return result;
    }

    async subscribe(channel: string): Promise<AhpSessionSnapshot> {
        const result = (await this.request('subscribe', { channel })) as { snapshot: AhpSessionSnapshot };
        this.subscribed.add(channel);
        if (!result?.snapshot) {
            throw new AhpError(`Agent host returned no snapshot for ${channel}`);
        }
        return result.snapshot;
    }

    /**
     * Supply a bearer token for a protected resource the host advertised in
     * `ahp-root://` state (e.g. GitHub Copilot). This is how providers are
     * authenticated unattended. The token is never logged.
     */
    async authenticate(resource: string, token: string, expiresIn?: number): Promise<void> {
        await this.request('authenticate', {
            channel: AHP_ROOT_CHANNEL,
            resource,
            token,
            ...(expiresIn ? { expiresIn } : {}),
        });
    }

    async createSession(sessionUri: string, provider: string, workingDirectories?: string[]): Promise<void> {
        await this.request('createSession', {
            channel: sessionUri,
            provider,
            ...(workingDirectories?.length ? { workingDirectories } : {}),
        });
    }

    sendTurn(chatUri: string, text: string, turnId = `turn-${Date.now()}`): string {
        this.dispatchAction(chatUri, {
            type: 'chat/turnStarted',
            turnId,
            message: { text, origin: { kind: 'user' } },
        });
        return turnId;
    }

    confirmToolCall(
        chatUri: string,
        turnId: string,
        toolCallId: string,
        approved: boolean,
        reason?: 'denied' | 'skipped',
    ): void {
        this.dispatchAction(chatUri, {
            type: 'chat/toolCallConfirmed',
            turnId,
            toolCallId,
            approved,
            confirmed: 'user-action',
            ...(approved ? {} : { reason: reason ?? 'denied' }),
        });
    }

    dispatchAction(channel: string, action: Record<string, unknown>): void {
        this.notify('dispatchAction', { channel, clientSeq: ++this.clientSeq, action });
    }

    onAction(handler: (envelope: AhpActionEnvelope) => void): () => void {
        this.actionHandlers.add(handler);
        return () => this.actionHandlers.delete(handler);
    }

    onResync(handler: (result: AhpInitializeResult) => void): () => void {
        this.resyncHandlers.add(handler);
        return () => this.resyncHandlers.delete(handler);
    }

    async waitForAction(
        predicate: (envelope: AhpActionEnvelope) => boolean,
        timeoutMs: number,
    ): Promise<AhpActionEnvelope> {
        return await new Promise<AhpActionEnvelope>((resolve, reject) => {
            const onAction = (envelope: AhpActionEnvelope) => {
                if (!predicate(envelope)) return;
                cleanup();
                resolve(envelope);
            };
            const timer = setTimeout(() => {
                cleanup();
                reject(new AhpError(`Timed out waiting for agent host action (${timeoutMs}ms)`));
            }, timeoutMs);
            const cleanup = () => {
                clearTimeout(timer);
                this.actionHandlers.delete(onAction);
            };
            this.actionHandlers.add(onAction);
        });
    }

    close(): void {
        this.userClosed = true;
        this.manualClose = true;
        for (const [, pending] of this.pending) {
            clearTimeout(pending.timer);
            pending.reject(new AhpError('Agent host connection closed'));
        }
        this.pending.clear();
        this.ws?.close();
        this.ws = undefined;
    }

    private teardownSocket(): void {
        this.manualClose = true;
        this.ws?.close();
        this.ws = undefined;
    }

    private async openSocket(): Promise<void> {
        // The real host (`code agent host`) only accepts the connection token as
        // the `tkn` query parameter; an Authorization header is rejected (403).
        // The URL is therefore secret-bearing and must never be logged: use safeUrl().
        let url = this.options.url;
        if (this.options.token) {
            const parsed = new URL(url);
            parsed.searchParams.set('tkn', this.options.token);
            url = parsed.toString();
        }
        await new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(url);
            let settled = false;

            // A permanent 'error' listener: after the promise settles, late socket
            // errors must not become unhandled EventEmitter errors (which would
            // crash the controller before it can record the failure / clean up).
            const onError = (error: unknown) => {
                const message = (error as { message?: string })?.message ?? String(error);
                if (settled) {
                    this.log(`socket error: ${redactSecrets(message)}`);
                    return;
                }
                settled = true;
                clearTimeout(timer);
                reject(new AhpError(`Failed to connect to agent host: ${redactSecrets(message)}`));
            };

            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                ws.terminate();
                reject(new AhpError(`Timed out connecting to agent host at ${safeUrl(this.options.url)}`));
            }, this.options.requestTimeoutMs ?? 10000);

            ws.on('error', onError);
            ws.once('open', () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                this.ws = ws;
                resolve();
            });
            ws.on('message', (data: Buffer) => this.handleMessage(data));
            ws.on('close', (code: number) => this.handleClose(code, ws));
        });
    }

    private handleMessage(data: Buffer): void {
        let message: Record<string, unknown>;
        try {
            message = JSON.parse(data.toString());
        } catch {
            this.log('received non-JSON message from agent host');
            return;
        }

        if (typeof message.id === 'number' && this.pending.has(message.id)) {
            const pending = this.pending.get(message.id)!;
            this.pending.delete(message.id);
            clearTimeout(pending.timer);
            if (message.error) {
                const error = message.error as { message?: string };
                pending.reject(new AhpError(error.message ?? 'Agent host request failed'));
            } else {
                pending.resolve(message.result);
            }
            return;
        }

        if (message.method === 'action' && message.params) {
            const params = message.params as { channel?: string; action?: Record<string, unknown>; serverSeq?: number };
            if (params.channel && params.action) {
                this.emitAction({
                    channel: params.channel,
                    action: params.action as AhpActionEnvelope['action'],
                    serverSeq: params.serverSeq ?? 0,
                });
            }
        }
    }

    private emitAction(envelope: AhpActionEnvelope): void {
        for (const handler of this.actionHandlers) {
            try {
                handler(envelope);
            } catch (error) {
                this.log(`action handler failed: ${stringify(error)}`);
            }
        }
    }

    private handleClose(code: number, socket?: WebSocket): void {
        if (this.manualClose || this.userClosed) return;
        // Only the currently established socket may trigger recovery. Sockets that never opened
        // (failed connect attempts) or were superseded by a reconnect must be ignored.
        if (!socket || socket !== this.ws) return;
        if (this.reconnecting) return;
        const reconnect = this.options.reconnect ?? {};
        if (reconnect.enabled === false) {
            this.log(`agent host connection closed (code ${code}); not reconnecting`);
            this.markLost(`Lost connection to the agent host (code ${code})`);
            return;
        }
        void this.reconnectLoop(code);
    }

    private async reconnectLoop(code: number): Promise<void> {
        const reconnect = this.options.reconnect ?? {};
        const maxAttempts = reconnect.maxAttempts ?? 3;
        this.reconnecting = true;
        try {
            // Reject in-flight requests: their replies died with the old socket.
            for (const [, pending] of this.pending) {
                clearTimeout(pending.timer);
                pending.reject(new AhpError('Agent host connection closed'));
            }
            this.pending.clear();

            let lastError = `code ${code}`;
            for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
                const delay = (reconnect.baseDelayMs ?? 500) * 2 ** (attempt - 1);
                this.log(`agent host connection closed (${lastError}); reconnect attempt ${attempt}/${maxAttempts} in ${delay}ms`);
                await new Promise((resolve) => setTimeout(resolve, delay));
                if (this.userClosed) return;
                try {
                    const result = await this.connect();
                    for (const handler of this.resyncHandlers) handler(result);
                    return;
                } catch (error) {
                    lastError = stringify(error);
                    this.log(`reconnect failed: ${lastError}`);
                }
            }
            this.markLost(`Lost connection to the agent host; ${maxAttempts} reconnect attempts failed (${lastError})`);
        } finally {
            this.reconnecting = false;
        }
    }

    private request(method: string, params: Record<string, unknown>): Promise<unknown> {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new AhpError('Agent host is not connected'));
        }
        const id = this.nextId++;
        const timeoutMs = this.options.requestTimeoutMs ?? 10000;
        return new Promise<unknown>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new AhpError(`Agent host request "${method}" timed out`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.ws!.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
        });
    }

    private notify(method: string, params: Record<string, unknown>): void {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            this.log(`cannot send "${method}": agent host is not connected`);
            return;
        }
        this.ws.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
    }

    private log(line: string): void {
        this.options.logger?.(`[ahp] ${redactSecrets(line)}`);
    }
}

function stringify(error: unknown): string {
    return redactSecrets(error instanceof Error ? error.message : String(error));
}

function safeUrl(url: string): string {
    try {
        const parsed = new URL(url);
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return 'agent-host';
    }
}
