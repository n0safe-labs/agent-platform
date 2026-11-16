const TIMEOUT_MS = 8_000;

export class SlackError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SlackError';
    }
}

async function post(fetchImpl: typeof fetch, url: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=utf-8', ...(token ? { authorization: `Bearer ${token}` } : {}) },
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

export interface SlackMessage {
    ts: string;
    user?: string;
    bot_id?: string;
    text?: string;
    thread_ts?: string;
}

/** Minimal Slack client: what this app needs, and nothing that needs OAuth. */
export class SlackClient {
    constructor(private readonly fetchImpl: typeof fetch) {}

    private async call(token: string, method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
        const result = await post(this.fetchImpl, `https://slack.com/api/${method}`, body, token);
        if (result.ok !== true) throw new SlackError(`Slack refused ${method}: ${String(result.error ?? 'unknown error')}`);
        return result;
    }

    /** Post as the bot (`chat.postMessage`). Needs a token with `chat:write`. Returns the message's timestamp. */
    async postMessage(token: string, channel: string, text: string, threadTs?: string): Promise<SlackMessage> {
        const result = await this.call(token, 'chat.postMessage', { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
        return { ts: String(result.ts ?? ''), text, ...(threadTs ? { thread_ts: threadTs } : {}) };
    }

    /** Replies of a thread, the parent message included. Needs `channels:history` (and the bot in the channel). */
    async replies(token: string, channel: string, ts: string): Promise<SlackMessage[]> {
        const result = await this.call(token, 'conversations.replies', { channel, ts, limit: '50' });
        return Array.isArray(result.messages) ? (result.messages as SlackMessage[]) : [];
    }

    /** Reply inside a thread (`chat.postMessage` with `thread_ts`). */
    reply(token: string, channel: string, ts: string, text: string): Promise<SlackMessage> {
        return this.postMessage(token, channel, text, ts);
    }

    /** Answer a slash command through its one-off `response_url`, with no bot token needed. */
    async respond(responseUrl: string, text: string, inChannel = true): Promise<void> {
        await post(this.fetchImpl, responseUrl, { response_type: inChannel ? 'in_channel' : 'ephemeral', text });
    }
}
