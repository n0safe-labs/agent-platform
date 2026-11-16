import { Injectable } from '@nestjs/common';
import type { NotifierPlugin, PlatformNotice, PluginContext } from '@agent-platform/plugin-sdk';
import { redactObject, redactSecrets, sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import type { ChannelState, DigestContent } from '@agent-platform/api-contracts/modules/notifications';

const WEBHOOK_TIMEOUT_MS = 5_000;
const EMAIL_TIMEOUT_MS = 5_000;
const EMAIL_NOTIFIER = /e-?mail|smtp|mailgun|sendgrid|postmark|resend/i;

/** A delivery problem with the HTTP status that explains it: 4xx is the caller's fault and is not retried. */
export class DeliveryError extends Error {
    constructor(
        message: string,
        readonly status: number | null = null,
        readonly retryable: boolean = true,
    ) {
        super(message);
        this.name = 'DeliveryError';
    }
}

export interface RetryOptions {
    attempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
    retryable?: (error: unknown) => boolean;
    onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const defaultRetryable = (error: unknown) => !(error instanceof DeliveryError) || error.retryable;

/** Run `work` again on a transient failure with exponential backoff: 250 ms, 500 ms, 1 s... */
export async function withRetry<T>(work: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
    const attempts = Math.max(1, options.attempts ?? 3);
    const base = Math.max(1, options.baseDelayMs ?? 250);
    const sleep = options.sleep ?? defaultSleep;
    const retryable = options.retryable ?? defaultRetryable;
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            return await work();
        } catch (error) {
            lastError = error;
            if (attempt === attempts - 1 || !retryable(error)) throw error;
            const delay = base * 2 ** attempt;
            options.onRetry?.(error, attempt + 1, delay);
            await sleep(delay);
        }
    }
    throw lastError;
}

/**
 * What a webhook receives. `text` is ready for Slack/Discord; `json` is the same thing for a machine. Only the digest's
 * own fields are copied and every string is redacted, so the payload can carry no token, URL or environment value.
 */
export function webhookPayload(content: DigestContent, user: string): { text: string; json: Record<string, unknown> } {
    const json = {
        version: 1,
        event: 'notification.digest',
        user,
        generatedAt: content.generatedAt,
        windowHours: content.windowHours,
        title: content.title,
        counts: content.counts,
        text: content.text,
        links: content.sections.flatMap((section) => section.entries.map((entry) => entry.link)).slice(0, 50),
    };
    return { text: content.text, json: redactObject(json) as Record<string, unknown> };
}

export interface WebhookDelivery {
    url: string;
    text: string;
    json: Record<string, unknown>;
    fetchImpl?: typeof fetch;
    attempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
    timeoutMs?: number;
}

/** POST the payload, retrying transient failures. A 4xx is reported once: repeating it cannot help. */
export async function deliverWebhook(delivery: WebhookDelivery): Promise<void> {
    const fetchImpl = delivery.fetchImpl ?? fetch;
    await withRetry(
        async () => {
            let response: Response;
            try {
                response = await fetchImpl(delivery.url, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ text: delivery.text, ...delivery.json }),
                    signal: AbortSignal.timeout(delivery.timeoutMs ?? WEBHOOK_TIMEOUT_MS),
                });
            } catch (error) {
                throw new DeliveryError(sanitizeError(error), null, true);
            }
            if (response.ok) return;
            const retry = response.status >= 500 || response.status === 429;
            throw new DeliveryError(`webhook answered ${response.status}`, response.status, retry);
        },
        { attempts: delivery.attempts, baseDelayMs: delivery.baseDelayMs, sleep: delivery.sleep },
    );
}

/** The enabled notifier that would carry e-mail, if any. Nothing about the configuration is read here. */
async function emailNotifier(registry: PluginRegistry): Promise<{ plugin: NotifierPlugin; ctx: PluginContext } | null> {
    for (const entry of await registry.enabledNotifiers()) {
        const manifest = entry.plugin.manifest;
        if (EMAIL_NOTIFIER.test(`${manifest.id} ${manifest.name} ${manifest.description}`)) return entry;
    }
    return null;
}

/** Channel status as the settings screen shows it: available, or why not. */
@Injectable()
export class NotificationDelivery {
    constructor(private readonly registry: PluginRegistry) {}

    async emailState(): Promise<ChannelState> {
        try {
            const entry = await emailNotifier(this.registry);
            return entry ? { available: true, reason: null, notifier: entry.plugin.manifest.id } : { available: false, reason: 'No e-mail notifier plugin is installed and enabled', notifier: null };
        } catch (error) {
            return { available: false, reason: sanitizeError(error), notifier: null };
        }
    }

    /** Hand the digest to the e-mail notifier. The plugin owns the destination (and the credential); nothing is returned but its id. */
    async sendEmail(user: string, content: DigestContent): Promise<string> {
        const entry = await emailNotifier(this.registry);
        if (!entry) throw new DeliveryError('No e-mail notifier plugin is installed and enabled', null, false);
        const notice: PlatformNotice = {
            type: content.counts.failures ? 'job.failed' : 'job.succeeded',
            at: content.generatedAt,
            title: content.title,
            repository: `notification-digest:${user}`,
            number: 0,
            url: null,
            summary: content.text,
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                entry.plugin.notify(entry.ctx, notice),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new DeliveryError('The e-mail notifier timed out', null, false)), EMAIL_TIMEOUT_MS);
                }),
            ]);
        } finally {
            if (timer) clearTimeout(timer);
        }
        return entry.plugin.manifest.id;
    }
}

/** Redact a diagnostic before it is stored on a notification or returned to a person. */
export const cleanDeliveryError = (error: unknown): string => redactSecrets(sanitizeError(error)).split('\n')[0].slice(0, 300);
