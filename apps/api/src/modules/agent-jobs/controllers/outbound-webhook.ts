import { createHmac, randomUUID } from 'crypto';

/**
 * Outbound webhook actions: post a templated JSON or Slack message for one selected event, retrying a few times and
 * returning a delivery record the dashboard keeps in its log. Pure on purpose: the controller owns storage.
 */
export const OUTBOUND_EVENTS = ['job.failed', 'approval.requested', 'review.completed'] as const;
export type OutboundEvent = (typeof OUTBOUND_EVENTS)[number];

export const OUTBOUND_TEMPLATES = ['json', 'slack'] as const;
export type OutboundTemplate = (typeof OUTBOUND_TEMPLATES)[number];

export interface OutboundWebhookConfig {
    url: string;
    template: OutboundTemplate;
    events: OutboundEvent[];
    /** When set, every request carries `x-agent-platform-signature: sha256=<hmac>`. */
    secret?: string | null;
}

export interface OutboundDeliveryRecord {
    id: string;
    event: OutboundEvent;
    at: string;
    ok: boolean;
    status: number | null;
    attempts: number;
    error: string | null;
}

interface Sample {
    title: string;
    detail: string;
    data: Record<string, unknown>;
}

const SAMPLES: Record<OutboundEvent, Sample> = {
    'job.failed': {
        title: 'Job failed',
        detail: 'The agent job failed on acme/app#12. Open the dashboard to see the reason.',
        data: { repository: 'acme/app', number: 12, jobId: 'job_sample', role: 'issue_solver', url: 'https://example.invalid/jobs/job_sample' },
    },
    'approval.requested': {
        title: 'Approval requested',
        detail: 'A job is waiting for a person to approve it on acme/app#12.',
        data: { repository: 'acme/app', number: 12, jobId: 'job_sample', role: 'issue_solver', url: 'https://example.invalid/jobs/job_sample' },
    },
    'review.completed': {
        title: 'Review completed',
        detail: 'The review of acme/app#34 finished. Open the pull request for the findings.',
        data: { repository: 'acme/app', number: 34, pullRequestUrl: 'https://example.invalid/acme/app/pull/34' },
    },
};

/** The body posted for one event. JSON keeps the fields; Slack takes the one `text` it understands. */
export function renderOutboundMessage(config: Pick<OutboundWebhookConfig, 'template'>, event: OutboundEvent, at = new Date().toISOString()): string {
    const sample = SAMPLES[event];
    if (config.template === 'slack') return JSON.stringify({ text: `*${sample.title}*\n${sample.detail}` });
    return JSON.stringify({ event, at, title: sample.title, text: sample.detail, data: sample.data });
}

/** Posts a sample of `event`, retrying failed attempts. Never throws: delivery problems are part of the record. */
export async function deliverOutboundWebhook(
    config: OutboundWebhookConfig,
    event: OutboundEvent,
    options: { fetchImpl?: typeof fetch; attempts?: number; delayMs?: number; id?: string } = {},
): Promise<OutboundDeliveryRecord> {
    const attemptsWanted = Math.min(Math.max(1, options.attempts ?? 3), 5);
    const delay = Math.max(0, options.delayMs ?? 250);
    const at = new Date().toISOString();
    const body = renderOutboundMessage(config, event, at);
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-agent-platform-event': event };
    if (config.secret) headers['x-agent-platform-signature'] = `sha256=${createHmac('sha256', config.secret).update(body).digest('hex')}`;
    const fetchImpl = options.fetchImpl ?? fetch;
    let status: number | null = null;
    let error: string | null = null;
    for (let attempt = 1; attempt <= attemptsWanted; attempt += 1) {
        status = null;
        error = null;
        try {
            const response = await fetchImpl(config.url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10_000) });
            status = response.status;
            if (response.ok) return { id: options.id ?? randomUUID(), event, at, ok: true, status, attempts: attempt, error: null };
            error = `the endpoint answered ${response.status}`;
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
        }
        if (attempt < attemptsWanted && delay) await new Promise((resolve) => setTimeout(resolve, delay * attempt));
    }
    return { id: options.id ?? randomUUID(), event, at, ok: false, status, attempts: attemptsWanted, error };
}
