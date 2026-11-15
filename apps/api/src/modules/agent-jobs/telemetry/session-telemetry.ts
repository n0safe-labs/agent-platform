/**
 * Per-job session telemetry: a span per model call and per tool call, recorded into the existing bounded span core and
 * emitted as one `agent.span` event each, plus latency-budget flags.
 *
 * Emission is best-effort: a rejected emit must never abort the turn. Payloads are redacted and size-capped, and the
 * span recorder caps the number of spans a single job can emit.
 */

import { redactSecrets } from '@/core/agent-runtime/utils/redaction';
import { LatencyGuard, type LatencyBreach, type LatencyBudgets } from './latency-budget';
import { SpanRecorder, type Span, type SpanAttributes, type SpanStatus } from './span';

export interface TelemetryEvent {
    type: string;
    message?: string;
    payload?: Record<string, unknown>;
}

export type TelemetryEmit = (event: TelemetryEvent) => void | Promise<void>;

export interface SessionTelemetryOptions {
    emit: TelemetryEmit;
    now?: () => number;
    random?: () => number;
    maxSpans?: number;
    budgets?: LatencyBudgets;
}

// Persisted types are prefixed with `agent.` by the job worker: `span` becomes `agent.span`.
export const SPAN_EVENT = 'span';
export const BUDGET_EVENT = 'budget';
export const DEFAULT_SESSION_MAX_SPANS = 400;
export const DEFAULT_SESSION_BUDGETS: LatencyBudgets = { default: 300_000 };
export const MAX_EVENT_ATTRIBUTES = 16;
export const MAX_EVENT_ATTRIBUTE_LENGTH = 200;

/** The event payload for a span: bounded, redacted, no nulls. */
export function spanEventPayload(span: Span): Record<string, unknown> | null {
    if (span.endTime === undefined) return null;
    return {
        spanId: span.spanId,
        traceId: span.traceId,
        ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
        kind: span.kind,
        name: span.name,
        startedAt: span.startTime,
        endedAt: span.endTime,
        durationMs: Math.max(0, span.endTime - span.startTime),
        status: span.status,
        attributes: boundedAttributes(span.attributes),
    };
}

export function boundedAttributes(attributes: SpanAttributes): SpanAttributes {
    const out: SpanAttributes = {};
    for (const [key, value] of Object.entries(attributes)) {
        if (Object.keys(out).length >= MAX_EVENT_ATTRIBUTES) break;
        if (typeof value === 'string') {
            out[key] = redactSecrets(value).slice(0, MAX_EVENT_ATTRIBUTE_LENGTH);
        } else if (value !== null) {
            out[key] = value;
        }
    }
    return out;
}

/** Tool names and ids are worker-supplied text: redact and cap before they reach an event row. */
export function toolAttributes(toolName: unknown, toolCallId: unknown): SpanAttributes {
    const attributes: SpanAttributes = {};
    if (typeof toolName === 'string' && toolName.trim()) attributes.toolName = toolName.trim().slice(0, 120);
    if (typeof toolCallId === 'string' && toolCallId.trim()) attributes.toolCallId = toolCallId.trim().slice(0, 120);
    return attributes;
}

export class SessionTelemetry {
    private readonly recorder: SpanRecorder;
    private readonly guard: LatencyGuard;
    private readonly emitFn: TelemetryEmit;
    private readonly nowFn: () => number;
    private readonly root: Span | null;
    private readonly tools = new Map<string, string>();
    private modelSpan?: string;
    private modelKey = 'model.call';
    private stopped = false;
    private finished = false;

    constructor(options: SessionTelemetryOptions) {
        this.emitFn = options.emit;
        this.nowFn = options.now ?? Date.now;
        this.recorder = new SpanRecorder({
            now: this.nowFn,
            ...(options.random ? { random: options.random } : {}),
            maxSpans: options.maxSpans ?? DEFAULT_SESSION_MAX_SPANS,
            scopeName: 'agent-platform/job-session',
        });
        this.guard = new LatencyGuard(options.budgets ?? DEFAULT_SESSION_BUDGETS);
        this.root = this.recorder.startSpan({ name: 'agent.session', kind: 'worker' });
    }

    /** False once a model overrun has stopped further model calls: safe only between calls, never during a tool. */
    get canStartModelCall(): boolean {
        return !this.stopped;
    }

    get droppedSpans(): number {
        return this.recorder.droppedSpans;
    }

    modelStarted(attributes: SpanAttributes = {}): void {
        if (this.modelSpan) return;
        const span = this.root
            ? this.recorder.childSpan(this.root.spanId, { name: 'model.call', kind: 'model', attributes })
            : this.recorder.startSpan({ name: 'model.call', kind: 'model', attributes });
        if (span) this.modelSpan = span.spanId;
        if (typeof attributes.model === 'string' && attributes.model.trim()) this.modelKey = attributes.model.trim();
    }

    async modelEnded(input: { status?: SpanStatus; attributes?: SpanAttributes } = {}): Promise<void> {
        const spanId = this.modelSpan;
        this.modelSpan = undefined;
        if (!spanId) return;
        const span = this.recorder.endSpan(spanId, { status: input.status ?? 'ok', attributes: input.attributes ?? {} });
        await this.emitSpan(span);
        if (span) await this.checkBudget({ durationMs: Math.max(0, (span.endTime ?? span.startTime) - span.startTime), model: this.modelKey });
    }

    toolStarted(toolCallId: unknown, toolName: unknown): void {
        const id = typeof toolCallId === 'string' ? toolCallId.trim() : '';
        if (!id || this.tools.has(id)) return;
        const span = this.root
            ? this.recorder.childSpan(this.root.spanId, {
                  name: 'tool.call',
                  kind: 'tool',
                  attributes: toolAttributes(toolName, id),
              })
            : this.recorder.startSpan({ name: 'tool.call', kind: 'tool', attributes: toolAttributes(toolName, id) });
        if (span) this.tools.set(id, span.spanId);
    }

    async toolCompleted(toolCallId: unknown, isError = false): Promise<void> {
        const id = typeof toolCallId === 'string' ? toolCallId.trim() : '';
        const spanId = id ? this.tools.get(id) : undefined;
        if (!id || !spanId) return;
        this.tools.delete(id);
        const span = this.recorder.endSpan(spanId, { status: isError ? 'error' : 'ok', attributes: isError ? { isError: true } : {} });
        await this.emitSpan(span);
        if (span) {
            const name = typeof span.attributes.toolName === 'string' ? span.attributes.toolName : 'tool.call';
            await this.checkBudget({ durationMs: Math.max(0, (span.endTime ?? span.startTime) - span.startTime), tool: name });
        }
    }

    /** Closes anything still open (a cancelled or failed turn) and the root span. Never throws. */
    async finish(): Promise<void> {
        if (this.finished) return;
        this.finished = true;
        const open = [...this.tools.values()];
        this.tools.clear();
        for (const spanId of open) {
            await this.emitSpan(this.recorder.endSpan(spanId, { status: 'error', attributes: { abandoned: true } }));
        }
        if (this.modelSpan) {
            const spanId = this.modelSpan;
            this.modelSpan = undefined;
            await this.emitSpan(this.recorder.endSpan(spanId, { status: 'error', attributes: { abandoned: true } }));
        }
        if (this.root) this.recorder.endSpan(this.root.spanId);
    }

    private async checkBudget(sample: { durationMs: number; model?: string; tool?: string }): Promise<void> {
        const breaches = this.guard.record(sample);
        for (const breach of breaches) {
            // Stopping is only safe between calls: a running tool must finish its side effect.
            const stop = breach.dimension === 'model' && this.tools.size === 0;
            if (stop) this.stopped = true;
            await this.safeEmit({
                type: BUDGET_EVENT,
                level: 'warn',
                message: `${breach.dimension} ${breach.key} over budget by ${Math.round(breach.overrunMs)}ms`,
                payload: budgetPayload(breach, stop ? 'stop' : 'flag', this.guard.totalOverrunMs),
            });
        }
    }

    private async emitSpan(span: Span | null): Promise<void> {
        const payload = span ? spanEventPayload(span) : null;
        if (!payload) return;
        await this.safeEmit({
            type: SPAN_EVENT,
            level: span?.status === 'error' ? 'warn' : 'debug',
            message: `${span?.kind ?? 'span'} ${span?.name ?? ''}`.trim(),
            payload,
        });
    }

    private async safeEmit(event: TelemetryEvent & { level?: 'debug' | 'info' | 'warn' | 'error' }): Promise<void> {
        try {
            await this.emitFn(event);
        } catch {
            // Telemetry must never break the turn.
        }
    }
}

export function budgetPayload(breach: LatencyBreach, action: 'flag' | 'stop', totalOverrunMs: number): Record<string, unknown> {
    return {
        dimension: breach.dimension,
        key: breach.key,
        budgetMs: breach.budgetMs,
        durationMs: breach.durationMs,
        overrunMs: breach.overrunMs,
        totalOverrunMs,
        action,
    };
}
