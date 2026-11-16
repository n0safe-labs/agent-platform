const TIMEOUT_MS = 8_000;

export class SlackError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SlackError';
    }
}

async function post(fetchImpl: typeof fetch, url: string, body: unknown): Promise<Record<string, unknown>> {
    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify(body),
            redirect: 'error',
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new SlackError('Could not reach Slack');
    }
    if (!response.ok) throw new SlackError(`Slack answered ${response.status}`);
    return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

/** Minimal Slack client: what this app needs, and nothing that needs OAuth. */
export class SlackClient {
    constructor(private readonly fetchImpl: typeof fetch) {}

    /** Post as the bot (`chat.postMessage`). Needs a token with `chat:write`. */
    async postMessage(token: string, channel: string, text: string): Promise<void> {
        const result = await post(this.fetchImpl, 'https://slack.com/api/chat.postMessage', { channel, text });
        if (result.ok !== true) throw new SlackError(`Slack refused the message: ${String(result.error ?? 'unknown error')}`);
    }

    /** Answer a slash command through its one-off `response_url`, with no bot token needed. */
    async respond(responseUrl: string, text: string, inChannel = true): Promise<void> {
        await post(this.fetchImpl, responseUrl, { response_type: inChannel ? 'in_channel' : 'ephemeral', text });
    }
}
