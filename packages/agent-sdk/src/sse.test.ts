import { describe, expect, test } from 'bun:test';
import { AgentApiError } from './errors';
import { parseSseFrame, SseParser, subscribeSse } from './sse';

const encoder = new TextEncoder();

describe('parseSseFrame', () => {
    test('parses event, id, retry and multi-line data', () => {
        const frame = parseSseFrame('event: job-event\nid: 7\nretry: 2500\ndata: {"seq":1,\ndata: "ok":true}');
        expect(frame).toEqual({ event: 'job-event', id: '7', retry: 2500, data: '{"seq":1,\n"ok":true}' });
    });

    test('ignores comments and dispatches only frames with data', () => {
        expect(parseSseFrame(': ping')).toBeNull();
        expect(parseSseFrame('event: job-event')).toBeNull();
        expect(parseSseFrame('data:hello')).toEqual({ event: 'message', data: 'hello', id: undefined, retry: undefined });
    });
});

describe('SseParser', () => {
    test('returns complete frames across chunk boundaries and CRLF line endings', () => {
        const parser = new SseParser();
        expect(parser.feed('event: job-event\ndata: {"a":')).toEqual([]);
        expect(parser.feed('1}\n\n')).toEqual([{ event: 'job-event', data: '{"a":1}', id: undefined, retry: undefined }]);
        expect(parser.feed('data: he')).toEqual([]);
        expect(parser.feed('llo\r\n\r\n')).toEqual([{ event: 'message', data: 'hello', id: undefined, retry: undefined }]);
        expect(parser.feed('data: split\r')).toEqual([]);
        expect(parser.feed('\n\r\n')).toEqual([{ event: 'message', data: 'split', id: undefined, retry: undefined }]);
    });

    test('returns several frames from one chunk and keeps the remainder buffered', () => {
        const parser = new SseParser();
        const frames = parser.feed('data: a\n\ndata: b\n\ndata: part');
        expect(frames.map((frame) => frame.data)).toEqual(['a', 'b']);
        expect(parser.feed('ial\n\n').map((frame) => frame.data)).toEqual(['partial']);
    });
});

describe('subscribeSse', () => {
    test('reconnects with Last-Event-ID and stops on a non-retryable HTTP error', async () => {
        const headers: Array<Record<string, string>> = [];
        let calls = 0;
        const fakeFetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            calls += 1;
            headers.push((init?.headers ?? {}) as Record<string, string>);
            if (calls === 1) {
                const stream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(encoder.encode('id: 1\nevent: job-event\ndata: {"seq":1}\n\n'));
                        controller.close();
                    },
                });
                return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
            }
            return new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: 'bad token' }), {
                status: 401,
                headers: { 'content-type': 'application/json' },
            });
        };

        const seen: string[] = [];
        const promise = subscribeSse({
            url: 'http://localhost:9005/agent-jobs/events/stream?jobId=x',
            fetch: fakeFetch,
            initialDelayMs: 1,
            onFrame: (frame) => seen.push(frame.data),
        });
        await expect(promise).rejects.toBeInstanceOf(AgentApiError);
        expect(calls).toBe(2);
        expect(seen).toEqual(['{"seq":1}']);
        expect(headers[1]?.['last-event-id']).toBe('1');
    });

    test('abort resolves the subscription', async () => {
        const controller = new AbortController();
        let calls = 0;
        const fakeFetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            calls += 1;
            const stream = new ReadableStream<Uint8Array>({
                start(streamController) {
                    streamController.enqueue(encoder.encode('event: job-event\ndata: {}\n\n'));
                    init?.signal?.addEventListener('abort', () => streamController.error(new DOMException('aborted', 'AbortError')));
                },
            });
            return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        };

        await subscribeSse({ url: 'http://localhost:9005/x', fetch: fakeFetch, signal: controller.signal, onFrame: () => controller.abort() });
        expect(calls).toBe(1);
    });
});
