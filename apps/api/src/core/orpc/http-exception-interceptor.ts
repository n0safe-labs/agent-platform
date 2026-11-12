import { HttpException } from '@nestjs/common';
import { ORPCError } from '@orpc/nest';

const CODES: Record<number, string> = {
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    405: 'METHOD_NOT_SUPPORTED',
    409: 'CONFLICT',
    422: 'UNPROCESSABLE_CONTENT',
    429: 'TOO_MANY_REQUESTS',
};

/** Message of a Nest HttpException without leaking its internals. */
function messageOf(error: HttpException): string {
    const response = error.getResponse();
    if (typeof response === 'string') return response;
    const message = (response as { message?: unknown }).message;
    if (Array.isArray(message)) return message.join('; ');
    return typeof message === 'string' ? message : error.message;
}

/**
 * Services throw Nest HttpExceptions (BadRequest, NotFound, Conflict ...). Inside an oRPC handler
 * an unknown error is a 500, so translate them to the matching ORPCError: callers get the right
 * HTTP status and message instead of "Internal server error".
 */
export function toOrpcError(error: unknown): unknown {
    // Plugins (including external ones, with their own copy of the SDK) report user-fixable problems by name.
    if (error instanceof Error && error.name === 'PluginUserError') {
        const raw = Number((error as { status?: unknown }).status);
        // A third party refusing the PLUGIN's credentials is not the dashboard user being signed out: never 401/403 here.
        const status = raw >= 400 && raw < 500 && raw !== 401 && raw !== 403 ? raw : 400;
        return new ORPCError(CODES[status] ?? 'BAD_REQUEST', { status, message: error.message });
    }
    if (error instanceof HttpException) {
        const status = error.getStatus();
        if (status >= 500) return error;
        return new ORPCError(CODES[status] ?? 'BAD_REQUEST', { status, message: messageOf(error) });
    }
    return error;
}

/** oRPC procedure interceptor (see ORPCModule.forRoot). */
export async function httpExceptionInterceptor<T>(options: { next: () => Promise<T> }): Promise<T> {
    try {
        return await options.next();
    } catch (error) {
        throw toOrpcError(error);
    }
}
