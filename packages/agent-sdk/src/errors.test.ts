import { describe, expect, test } from 'bun:test';
import { AgentApiError, errorFromResponse, parseAgentError } from './errors';

describe('parseAgentError', () => {
    test('reads the oRPC error body, status and request id header', () => {
        const headers = new Headers({ 'x-request-id': 'req-123' });
        const error = parseAgentError(404, headers, { defined: false, code: 'NOT_FOUND', status: 404, message: 'Job not found' });
        expect(error).toBeInstanceOf(AgentApiError);
        expect(error).toMatchObject({ status: 404, code: 'NOT_FOUND', message: 'Job not found', requestId: 'req-123' });
        expect(error.describe()).toBe('404 NOT_FOUND: Job not found (request id req-123)');
    });

    test('falls back to body request id and a synthetic code', () => {
        const error = parseAgentError(500, new Headers(), { message: 'boom', requestId: 'body-id' });
        expect(error.code).toBe('HTTP_500');
        expect(error.requestId).toBe('body-id');
    });

    test('keeps plain-text and HTML bodies readable', () => {
        expect(parseAgentError(502, undefined, '<html>bad gateway</html>').message).toBe('<html>bad gateway</html>');
        expect(parseAgentError(500, undefined, undefined).message).toBe('Request failed with HTTP 500');
    });
});

describe('errorFromResponse', () => {
    test('parses a JSON error response', async () => {
        const response = new Response(JSON.stringify({ code: 'BAD_REQUEST', message: 'invalid input' }), {
            status: 400,
            headers: { 'content-type': 'application/json', 'x-request-id': 'r-1' },
        });
        const error = await errorFromResponse(response);
        expect(error).toMatchObject({ status: 400, code: 'BAD_REQUEST', message: 'invalid input', requestId: 'r-1' });
    });

    test('does not throw on a non-JSON error response', async () => {
        const error = await errorFromResponse(new Response('upstream exploded', { status: 503 }));
        expect(error.status).toBe(503);
        expect(error.message).toBe('upstream exploded');
    });
});
