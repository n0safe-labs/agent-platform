import { AgentApiError, errorFromResponse } from './errors';
import type { FetchLike } from './fetch';
import type { AgentJobEvent } from './types';
import { buildUrl } from './url';

/** One Server-Sent Event frame. `data` is the payload with multi-line values joined by a newline. */
export interface SseFrame {
    event: string;
    data: string;
    id?: string;
    retry?: number;
}

/** Parses one raw frame (without the blank-line separator). Returns null for comments and frames without data. */
export function parseSseFrame(raw: string): SseFrame | null {
    let event = 'message';
    let id: string | undefined;
    let retry: number | undefined;
    const data: string[] = [];
    for (const line of raw.split('\n')) {
        if (line === '' || line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        switch (field) {
            case 'event':
                event = value || 'message';
                break;
            case 'data':
                data.push(value);
                break;
            case 'id':
                id = value;
                break;
            case 'retry': {
                const parsed = Number(value);
                if (Number.isFinite(parsed) && parsed >= 0) retry = parsed;
                break;
            }
            default:
                break;
        }
    }
    if (data.length === 0) return null;
    return { event, data: data.join('\n'), id, retry };
}

/** Incremental SSE parser: feed decoded text chunks, get complete frames. CRLF and LF both work, including split chunks. */
export class SseParser {
    private buffer = '';
    private readonly frames: SseFrame[] = [];

    feed(chunk: string): SseFrame[] {
        this.buffer += chunk;
        if (this.buffer.includes('\r')) {
            // Leave a trailing lone CR for the next chunk: it may be the first half of a CRLF.
            this.buffer = this.buffer.replace(/\r\n/g, '\n').replace(/\r(?!$)/g, '\n');
        }
        for (;;) {
            const end = this.buffer.indexOf('\n\n');
            if (end < 0) break;
            const raw = this.buffer.slice(0, end);
            this.buffer = this.buffer.slice(end + 2);
            const frame = parseSseFrame(raw);
            if (frame) this.frames.push(frame);
        }
        return this.frames.splice(0, this.frames.length);
    }
}

export interface SseSubscribeOptions {
    url: string;
    headers?: Record<string, string>;
    fetch?: FetchLike;
    credentials?: 'include' | 'same-origin' | 'omit';
    signal?: AbortSignal;
    /** Called for every parsed frame. */
    onFrame(frame: SseFrame): void;
    /** Called before each connection attempt, after a successful response. */
    onOpen?(): void;
    /** Called after a dropped connection or a retryable HTTP status, before the backoff wait. */
    onError?(error: Error, attempt: number): void;
    /** Default true. */
    reconnect?: boolean;
    initialDelayMs?: number;
    maxDelayMs?: number;
    /** Maximum consecutive failed reconnects before throwing. Unlimited by default. */
    maxAttempts?: number;
    /** Sent as `Last-Event-ID` on the first connection (subsequent ones use the last frame id). */
    lastEventId?: string;
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function isRetryable(error: unknown): boolean {
    return !(error instanceof AgentApiError) || RETRYABLE_STATUS.has(error.status);
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    if (ms <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done(): void {
            clearTimeout(timer);
            signal?.removeEventListener('abort', done);
            resolve();
        }
        signal?.addEventListener('abort', done, { once: true });
    });
}

/**
 * Opens an SSE stream, parses frames, and reconnects with exponential backoff until the caller aborts.
 * Aborting resolves the promise instead of throwing; a non-retryable HTTP error is thrown.
 */
export async function subscribeSse(options: SseSubscribeOptions): Promise<void> {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const reconnect = options.reconnect ?? true;
    const initialDelayMs = options.initialDelayMs ?? 500;
    const maxDelayMs = options.maxDelayMs ?? 15000;

    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (options.signal?.aborted) return;
    options.signal?.addEventListener('abort', abort, { once: true });

    let attempt = 0;
    let lastEventId = options.lastEventId;
    try {
        while (!controller.signal.aborted) {
            try {
                const headers: Record<string, string> = {
                    accept: 'text/event-stream',
                    'cache-control': 'no-cache',
                    ...options.headers,
                };
                if (lastEventId) headers['last-event-id'] = lastEventId;
                const response = await fetchImpl(options.url, {
                    method: 'GET',
                    headers,
                    credentials: options.credentials,
                    signal: controller.signal,
                });
                if (!response.ok) throw await errorFromResponse(response);
                attempt = 0;
                options.onOpen?.();
                if (!response.body) throw new Error('SSE response has no body');

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                const parser = new SseParser();
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    for (const frame of parser.feed(decoder.decode(value, { stream: true }))) {
                        if (frame.id !== undefined) lastEventId = frame.id;
                        options.onFrame(frame);
                    }
                }
                if (!reconnect) return;
            } catch (error) {
                if (controller.signal.aborted) return;
                if (!isRetryable(error)) throw error;
                attempt += 1;
                options.onError?.(error instanceof Error ? error : new Error(String(error)), attempt);
                if (!reconnect) throw error;
                if (options.maxAttempts !== undefined && attempt >= options.maxAttempts) throw error;
            }

            if (controller.signal.aborted || !reconnect) return;
            const delay = Math.min(maxDelayMs, initialDelayMs * 2 ** Math.max(0, attempt - 1));
            await sleep(delay, controller.signal);
        }
    } finally {
        options.signal?.removeEventListener('abort', abort);
    }
}

export interface JobEventSubscribeOptions {
    signal?: AbortSignal;
    headers?: Record<string, string>;
    fetch?: FetchLike;
    credentials?: 'include' | 'same-origin' | 'omit';
    /** Resume after this sequence number. */
    afterSeq?: number;
    /** Parse each `job-event` frame and call this. Malformed payloads are reported through `onError` and skipped. */
    onEvent(event: AgentJobEvent): void;
    onOpen?(): void;
    onError?(error: Error, attempt: number): void;
    reconnect?: boolean;
    initialDelayMs?: number;
    maxDelayMs?: number;
    maxAttempts?: number;
    lastEventId?: string;
}

/** Subscribes to `/agent-jobs/events/stream`, with automatic reconnect and `Last-Event-ID` resumption. */
export function subscribeJobEvents(baseUrl: string, jobId: string, options: JobEventSubscribeOptions): Promise<void> {
    const url = buildUrl(baseUrl, '/agent-jobs/events/stream', { jobId, afterSeq: options.afterSeq });
    return subscribeSse({
        url,
        headers: options.headers,
        fetch: options.fetch,
        credentials: options.credentials,
        signal: options.signal,
        reconnect: options.reconnect,
        initialDelayMs: options.initialDelayMs,
        maxDelayMs: options.maxDelayMs,
        maxAttempts: options.maxAttempts,
        lastEventId: options.lastEventId,
        onOpen: options.onOpen,
        onFrame: (frame) => {
            if (frame.event !== 'job-event' && frame.event !== 'message') return;
            try {
                options.onEvent(JSON.parse(frame.data) as AgentJobEvent);
            } catch (error) {
                options.onError?.(error instanceof Error ? error : new Error(String(error)), 0);
            }
        },
    });
}
