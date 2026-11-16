/**
 * OTLP/HTTP export with batching and bounded retries.
 *
 * The payload follows the OTLP JSON encoding for traces. Export is opt-in and off unless the caller configures an
 * endpoint; `preview()` is a dry run that returns the exact body without sending it. Retries use exponential backoff
 * and stop on 4xx (a bad payload or token will not improve by retrying).
 */

import type { Span } from './span';

export interface OtlpExportConfig {
    /** Full OTLP traces URL, e.g. `https://collector.example.com/v1/traces`. */
    endpoint: string;
    headers?: Readonly<Record<string, string>>;
    /** Resource attributes added to every request. */
    resource?: Readonly<Record<string, string | number | boolean>>;
    serviceName?: string;
    batchSize?: number;
    maxRetries?: number;
    backoffMs?: number;
    maxBackoffMs?: number;
}

export interface OtlpExportPreview {
    url: string;
    /** Header names only: values (a token) are never shown in a preview. */
    headerNames: string[];
    batches: number;
    body: string;
    payload: unknown;
}

export interface OtlpExportResult {
    sent: number;
    batches: number;
    retries: number;
    failures: number;
    error?: string;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text?: () => Promise<string> }>;
type Sleep = (ms: number) => Promise<void>;

interface OtlpAttribute {
    key: string;
    value: { stringValue?: string; intValue?: string; doubleValue?: number; boolValue?: boolean };
}

const toNanos = (ms: number): string => (BigInt(Math.round(ms)) * 1_000_000n).toString();
const SPAN_KIND: Record<Span['kind'], number> = { queue: 4, model: 3, tool: 3, phase: 1, worker: 5, gate: 1 };
const STATUS_CODE: Record<Span['status'], number> = { unset: 0, ok: 1, error: 2 };

const attributes = (source: Readonly<Record<string, string | number | boolean | null>> | undefined): OtlpAttribute[] => {
    const out: OtlpAttribute[] = [];
    for (const [key, value] of Object.entries(source ?? {})) {
        if (value === null || value === undefined) continue;
        out.push({
            key,
            value:
                typeof value === 'boolean'
                    ? { boolValue: value }
                    : typeof value === 'number'
                      ? Number.isInteger(value)
                          ? { intValue: String(value) }
                          : { doubleValue: value }
                      : { stringValue: String(value) },
        });
    }
    return out;
};

export function spansToOtlp(spans: readonly Span[], options: { resource?: Readonly<Record<string, string | number | boolean>>; serviceName?: string } = {}): unknown {
    const resource = { ...(options.resource ?? {}), ...(options.serviceName ? { 'service.name': options.serviceName } : {}) };
    return {
        resourceSpans: [
            {
                resource: { attributes: attributes(resource) },
                scopeSpans: [
                    {
                        scope: { name: 'agent-platform/agent-jobs' },
                        spans: spans.map((span) => ({
                            traceId: span.traceId,
                            spanId: span.spanId,
                            ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
                            name: span.name,
                            kind: SPAN_KIND[span.kind],
                            startTimeUnixNano: toNanos(span.startTime),
                            ...(span.endTime === undefined ? {} : { endTimeUnixNano: toNanos(span.endTime) }),
                            attributes: attributes(span.attributes),
                            status: { code: STATUS_CODE[span.status] },
                            events: span.events.map((event) => ({ timeUnixNano: toNanos(event.at), name: event.name, attributes: attributes(event.attributes) })),
                        })),
                    },
                ],
            },
        ],
    };
}

const batchesOf = <T>(items: readonly T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
    return out;
};

const positive = (value: number | undefined, fallback: number, label: string): number => {
    const resolved = value ?? fallback;
    if (!Number.isInteger(resolved) || resolved <= 0) throw new RangeError(`${label} must be a positive integer`);
    return resolved;
};

export class OtlpExporter {
    private readonly config: Required<Pick<OtlpExportConfig, 'endpoint' | 'batchSize' | 'maxRetries' | 'backoffMs' | 'maxBackoffMs'>> & OtlpExportConfig;
    private readonly fetchFn: FetchLike;
    private readonly sleep: Sleep;

    constructor(config: OtlpExportConfig, deps: { fetch?: FetchLike; sleep?: Sleep } = {}) {
        if (!config.endpoint.trim()) throw new TypeError('OTLP endpoint must be a non-empty URL');
        this.config = {
            ...config,
            batchSize: positive(config.batchSize, 512, 'batchSize'),
            maxRetries: config.maxRetries ?? 3,
            backoffMs: positive(config.backoffMs, 250, 'backoffMs'),
            maxBackoffMs: positive(config.maxBackoffMs, 10_000, 'maxBackoffMs'),
        };
        if (!Number.isInteger(this.config.maxRetries) || this.config.maxRetries < 0) throw new RangeError('maxRetries must be a non-negative integer');
        this.fetchFn = deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
        this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    }

    preview(spans: readonly Span[]): OtlpExportPreview {
        const batches = this.bodies(spans);
        return {
            url: this.config.endpoint,
            headerNames: Object.keys(this.config.headers ?? {}).sort(),
            batches: batches.length,
            body: batches[0] ?? this.body([]),
            payload: spansToOtlp(spans, this.config),
        };
    }

    /** Send every span, one batch at a time. A failed batch is retried; later batches still go. */
    async export(spans: readonly Span[]): Promise<OtlpExportResult> {
        const result: OtlpExportResult = { sent: 0, batches: 0, retries: 0, failures: 0 };
        for (const body of this.bodies(spans)) {
            result.batches += 1;
            const outcome = await this.send(body);
            result.retries += outcome.retries;
            if (outcome.ok) result.sent += JSON.parse(body).resourceSpans[0].scopeSpans[0].spans.length;
            else {
                result.failures += 1;
                result.error = outcome.error;
            }
        }
        return result;
    }

    private bodies(spans: readonly Span[]): string[] {
        const size = this.config.batchSize;
        return batchesOf(spans, size).map((batch) => this.body(batch));
    }

    private body(spans: readonly Span[]): string {
        return JSON.stringify(spansToOtlp(spans, { resource: this.config.resource, serviceName: this.config.serviceName }));
    }

    private async send(body: string): Promise<{ ok: boolean; retries: number; error?: string }> {
        let lastError = '';
        for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
            try {
                const response = await this.fetchFn(this.config.endpoint, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', ...(this.config.headers ?? {}) },
                    body,
                });
                if (response.ok) return { ok: true, retries: attempt };
                lastError = `OTLP endpoint returned ${response.status}`;
                if (response.status < 500) return { ok: false, retries: attempt, error: lastError };
            } catch (error) {
                lastError = error instanceof Error ? error.message : String(error);
            }
            if (attempt < this.config.maxRetries) await this.sleep(Math.min(this.config.maxBackoffMs, this.config.backoffMs * 2 ** attempt));
        }
        return { ok: false, retries: this.config.maxRetries, error: lastError };
    }
}
