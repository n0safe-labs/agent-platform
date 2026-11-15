export interface HeadersLike {
    get(name: string): string | null;
}

export interface AgentApiErrorInit {
    status: number;
    code: string;
    message: string;
    requestId?: string;
    body?: unknown;
}

/** An HTTP error from the API, carrying the oRPC `code`, the HTTP status and a request id when the server sent one. */
export class AgentApiError extends Error {
    readonly status: number;
    readonly code: string;
    readonly requestId: string | undefined;
    readonly body: unknown;

    constructor(init: AgentApiErrorInit) {
        super(init.message);
        this.name = 'AgentApiError';
        this.status = init.status;
        this.code = init.code;
        this.requestId = init.requestId;
        this.body = init.body;
    }

    /** `404 NOT_FOUND: job not found (request id abc)` — safe to show to a person. */
    describe(): string {
        const base = `${this.status} ${this.code}: ${this.message}`;
        return this.requestId ? `${base} (request id ${this.requestId})` : base;
    }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function firstString(...values: unknown[]): string | undefined {
    for (const value of values) if (typeof value === 'string' && value.trim() !== '') return value;
    return undefined;
}

const REQUEST_ID_HEADERS = ['x-request-id', 'request-id', 'x-correlation-id'];

export function parseAgentError(status: number, headers: HeadersLike | undefined, body: unknown): AgentApiError {
    const record = asRecord(body);
    const data = asRecord(record?.data);
    const nested = asRecord(record?.error);
    const requestId =
        firstString(...REQUEST_ID_HEADERS.map((name) => headers?.get(name) ?? undefined), record?.requestId, data?.requestId, nested?.requestId) ?? undefined;
    const code = firstString(record?.code, nested?.code) ?? `HTTP_${status}`;
    const message =
        firstString(record?.message, nested?.message) ??
        (typeof body === 'string' && body.trim() !== '' ? body : undefined) ??
        `Request failed with HTTP ${status}`;
    return new AgentApiError({ status, code, message, requestId, body });
}

/** Reads and parses an error response without assuming the body is JSON. */
export async function errorFromResponse(response: Response): Promise<AgentApiError> {
    const text = await response.text().catch(() => '');
    let body: unknown = text;
    if (text.trim() !== '') {
        try {
            body = JSON.parse(text);
        } catch {
            // Keep the raw text: a proxy or a crash can return HTML.
        }
    }
    return parseAgentError(response.status, response.headers, body);
}

export function isAgentApiError(error: unknown): error is AgentApiError {
    return error instanceof AgentApiError;
}
