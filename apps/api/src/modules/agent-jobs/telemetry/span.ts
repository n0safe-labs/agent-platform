/**
 * Bounded span model and recorder.
 *
 * IDs are deterministic when `now` and `random` are injected: a per-recorder sequence is appended to random hex, so
 * repeated random values still produce unique IDs. Exporters are pure and never perform network calls.
 */

export type SpanKind = 'queue' | 'model' | 'tool' | 'phase' | 'worker' | 'gate';
export type SpanStatus = 'unset' | 'ok' | 'error';
export type AttributeValue = string | number | boolean | null;
export type SpanAttributes = Record<string, AttributeValue>;

export const SPAN_KINDS: readonly SpanKind[] = ['queue', 'model', 'tool', 'phase', 'worker', 'gate'];

export const SPAN_LIMITS = {
    maxSpans: 2000,
    maxEvents: 64,
    maxAttributes: 32,
    maxAttributeLength: 1024,
    maxEventAttributes: 16,
} as const;

export interface SpanEvent {
    name: string;
    at: number;
    attributes: SpanAttributes;
}

export interface Span {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    kind: SpanKind;
    name: string;
    startTime: number;
    endTime?: number;
    attributes: SpanAttributes;
    status: SpanStatus;
    events: SpanEvent[];
}

export interface SpanRecorderOptions {
    now?: () => number;
    random?: () => number;
    maxSpans?: number;
    maxEventsPerSpan?: number;
    maxAttributesPerSpan?: number;
    resource?: SpanAttributes;
    scopeName?: string;
}

export interface StartSpanInput {
    name: string;
    kind: SpanKind;
    parentSpanId?: string;
    traceId?: string;
    startTime?: number;
    attributes?: SpanAttributes;
    status?: SpanStatus;
}

export interface EndSpanInput {
    endTime?: number;
    status?: SpanStatus;
    attributes?: SpanAttributes;
}

export interface SpanRecorderSnapshot {
    spans: Span[];
    droppedSpans: number;
}

export interface OtlpAttribute {
    key: string;
    value: { stringValue?: string; intValue?: string; doubleValue?: number; boolValue?: boolean };
}

export interface OtlpSpan {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    name: string;
    kind: number;
    startTimeUnixNano: string;
    endTimeUnixNano?: string;
    attributes: OtlpAttribute[];
    status: { code: number };
    events: { timeUnixNano: string; name: string; attributes: OtlpAttribute[] }[];
}

export interface OtlpPayload {
    resourceSpans: {
        resource: { attributes: OtlpAttribute[] };
        scopeSpans: { scope: { name: string; version?: string }; spans: OtlpSpan[] }[];
    }[];
}

export const OTLP_SPAN_KIND: Record<SpanKind, number> = {
    queue: 4,
    model: 3,
    tool: 3,
    phase: 1,
    worker: 5,
    gate: 1,
};

const SPAN_STATUS_CODE: Record<SpanStatus, number> = { unset: 0, ok: 1, error: 2 };

const finite = (value: unknown, label: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
    return value;
};

const nonEmpty = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${label} must be a non-empty string`);
    return value.trim();
};

const isKind = (value: unknown): value is SpanKind => SPAN_KINDS.includes(value as SpanKind);

const toNanos = (milliseconds: number): string => (BigInt(Math.round(milliseconds)) * 1_000_000n).toString();

const normalizeValue = (value: AttributeValue, key: string): AttributeValue => {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return finite(value, `attribute "${key}"`);
    if (typeof value === 'string') {
        return value.length > SPAN_LIMITS.maxAttributeLength
            ? value.slice(0, SPAN_LIMITS.maxAttributeLength - 1) + '…'
            : value;
    }
    throw new TypeError(`attribute "${key}" must be a primitive value`);
};

const copyAttributes = (source: SpanAttributes | undefined, max: number): SpanAttributes => {
    const target: SpanAttributes = {};
    if (!source) return target;
    for (const [key, value] of Object.entries(source)) {
        if (Object.keys(target).length >= max) break;
        const name = nonEmpty(key, 'attribute key');
        target[name] = normalizeValue(value, name);
    }
    return target;
};

/** Sets an attribute in place, ignoring new keys once the span cap is reached. */
export const setSpanAttribute = (
    span: Span,
    key: string,
    value: AttributeValue,
    maxAttributes: number = SPAN_LIMITS.maxAttributes,
): void => {
    const name = nonEmpty(key, 'attribute key');
    const exists = Object.prototype.hasOwnProperty.call(span.attributes, name);
    if (!exists && Object.keys(span.attributes).length >= maxAttributes) return;
    span.attributes[name] = normalizeValue(value, name);
};

/** Appends an event in place, ignoring events once the span cap is reached. */
export const addSpanEvent = (
    span: Span,
    name: string,
    at: number,
    attributes: SpanAttributes = {},
    maxEvents: number = SPAN_LIMITS.maxEvents,
    maxAttributes: number = SPAN_LIMITS.maxEventAttributes,
): void => {
    if (span.events.length >= maxEvents) return;
    span.events.push({
        name: nonEmpty(name, 'event name'),
        at: finite(at, 'event time'),
        attributes: copyAttributes(attributes, maxAttributes),
    });
};

const cloneSpan = (span: Span): Span => ({
    traceId: span.traceId,
    spanId: span.spanId,
    ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
    kind: span.kind,
    name: span.name,
    startTime: span.startTime,
    ...(span.endTime === undefined ? {} : { endTime: span.endTime }),
    attributes: { ...span.attributes },
    status: span.status,
    events: span.events.map((event) => ({ ...event, attributes: { ...event.attributes } })),
});

const toOtlpValue = (value: AttributeValue): OtlpAttribute['value'] | null => {
    if (value === null) return null;
    if (typeof value === 'boolean') return { boolValue: value };
    if (typeof value === 'number') {
        return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
    }
    return { stringValue: value };
};

const toOtlpAttributes = (attributes: SpanAttributes): OtlpAttribute[] => {
    const result: OtlpAttribute[] = [];
    for (const [key, value] of Object.entries(attributes)) {
        const converted = toOtlpValue(value);
        if (converted) result.push({ key, value: converted });
    }
    return result;
};

export class SpanRecorder {
    private readonly spans: Span[] = [];
    private readonly byId = new Map<string, Span>();
    private readonly nowFn: () => number;
    private readonly randomFn: () => number;
    private readonly maxSpans: number;
    private readonly maxEvents: number;
    private readonly maxAttributes: number;
    private readonly resource: SpanAttributes;
    private readonly scopeName: string;
    private spanSequence = 0;
    private traceSequence = 0;
    private dropped = 0;

    constructor(options: SpanRecorderOptions = {}) {
        this.nowFn = options.now ?? Date.now;
        this.randomFn = options.random ?? Math.random;
        this.maxSpans = options.maxSpans ?? SPAN_LIMITS.maxSpans;
        this.maxEvents = options.maxEventsPerSpan ?? SPAN_LIMITS.maxEvents;
        this.maxAttributes = options.maxAttributesPerSpan ?? SPAN_LIMITS.maxAttributes;
        this.scopeName = options.scopeName ?? 'agent-platform/agent-jobs';
        this.resource = copyAttributes(options.resource, this.maxAttributes);
        for (const [label, limit] of [
            ['maxSpans', this.maxSpans],
            ['maxEventsPerSpan', this.maxEvents],
            ['maxAttributesPerSpan', this.maxAttributes],
        ] as const) {
            if (!Number.isInteger(limit) || limit <= 0) throw new RangeError(`${label} must be a positive integer`);
        }
    }

    get size(): number {
        return this.spans.length;
    }

    get droppedSpans(): number {
        return this.dropped;
    }

    private now(): number {
        return finite(this.nowFn(), 'clock');
    }

    private randomHex(length: number): string {
        let out = '';
        for (let index = 0; index < length; index += 1) {
            const value = this.randomFn();
            if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) {
                throw new RangeError('random() must return a number in [0, 1)');
            }
            out += Math.floor(value * 16).toString(16);
        }
        return out;
    }

    private nextTraceId(): string {
        this.traceSequence = (this.traceSequence + 1) >>> 0;
        return this.randomHex(24) + this.traceSequence.toString(16).padStart(8, '0');
    }

    private nextSpanId(): string {
        this.spanSequence = (this.spanSequence + 1) >>> 0;
        return this.randomHex(8) + this.spanSequence.toString(16).padStart(8, '0');
    }

    startSpan(input: StartSpanInput): Span | null {
        if (!input || typeof input !== 'object') throw new TypeError('span input is required');
        const name = nonEmpty(input.name, 'span name');
        if (!isKind(input.kind)) throw new TypeError(`unknown span kind "${String(input.kind)}"`);
        if (input.status !== undefined && !['unset', 'ok', 'error'].includes(input.status)) {
            throw new TypeError(`unknown span status "${String(input.status)}"`);
        }
        if (this.spans.length >= this.maxSpans) {
            this.dropped += 1;
            return null;
        }

        const parent = input.parentSpanId === undefined ? undefined : this.byId.get(input.parentSpanId);
        if (input.parentSpanId !== undefined && !parent && input.traceId === undefined) {
            throw new RangeError(`unknown parent span "${input.parentSpanId}"`);
        }
        const traceId =
            input.traceId === undefined ? (parent?.traceId ?? this.nextTraceId()) : nonEmpty(input.traceId, 'traceId');
        const startTime = input.startTime === undefined ? this.now() : finite(input.startTime, 'startTime');

        const span: Span = {
            traceId,
            spanId: this.nextSpanId(),
            ...(input.parentSpanId === undefined ? {} : { parentSpanId: input.parentSpanId }),
            kind: input.kind,
            name,
            startTime,
            attributes: copyAttributes(input.attributes, this.maxAttributes),
            status: input.status ?? 'unset',
            events: [],
        };
        this.spans.push(span);
        this.byId.set(span.spanId, span);
        return span;
    }

    childSpan(parentSpanId: string, input: Omit<StartSpanInput, 'parentSpanId'>): Span | null {
        return this.startSpan({ ...input, parentSpanId });
    }

    endSpan(spanId: string, input: EndSpanInput = {}): Span | null {
        const span = this.byId.get(spanId);
        if (!span) return null;
        if (span.endTime !== undefined) throw new RangeError(`span "${spanId}" already ended`);
        const endTime = input.endTime === undefined ? this.now() : finite(input.endTime, 'endTime');
        if (endTime < span.startTime) throw new RangeError('endTime must not precede startTime');
        span.endTime = endTime;
        span.status = input.status ?? (span.status === 'unset' ? 'ok' : span.status);
        for (const [key, value] of Object.entries(copyAttributes(input.attributes, this.maxAttributes))) {
            setSpanAttribute(span, key, value, this.maxAttributes);
        }
        return span;
    }

    addEvent(spanId: string, name: string, attributes: SpanAttributes = {}, at?: number): boolean {
        const span = this.byId.get(spanId);
        if (!span) return false;
        const before = span.events.length;
        addSpanEvent(span, name, at === undefined ? this.now() : finite(at, 'event time'), attributes, this.maxEvents);
        return span.events.length > before;
    }

    setAttribute(spanId: string, key: string, value: AttributeValue): boolean {
        const span = this.byId.get(spanId);
        if (!span) return false;
        const before = Object.keys(span.attributes).length;
        setSpanAttribute(span, key, value, this.maxAttributes);
        return Object.keys(span.attributes).length > before || Object.prototype.hasOwnProperty.call(span.attributes, key);
    }

    getSpan(spanId: string): Span | null {
        return this.byId.get(spanId) ?? null;
    }

    all(): Span[] {
        return [...this.spans];
    }

    forTrace(traceId: string): Span[] {
        return this.spans.filter((span) => span.traceId === traceId);
    }

    traceIds(): string[] {
        return [...new Set(this.spans.map((span) => span.traceId))];
    }

    toJSON(): SpanRecorderSnapshot {
        return { spans: this.spans.map(cloneSpan), droppedSpans: this.dropped };
    }

    toOTLP(): OtlpPayload {
        const resourceAttributes = toOtlpAttributes(this.resource);
        if (!this.resource['service.name']) {
            resourceAttributes.push({ key: 'service.name', value: { stringValue: 'agent-platform' } });
        }
        return {
            resourceSpans: [
                {
                    resource: { attributes: resourceAttributes },
                    scopeSpans: [
                        {
                            scope: { name: this.scopeName },
                            spans: this.spans.map((span) => ({
                                traceId: span.traceId,
                                spanId: span.spanId,
                                ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
                                name: span.name,
                                kind: OTLP_SPAN_KIND[span.kind],
                                startTimeUnixNano: toNanos(span.startTime),
                                ...(span.endTime === undefined ? {} : { endTimeUnixNano: toNanos(span.endTime) }),
                                attributes: toOtlpAttributes(span.attributes),
                                status: { code: SPAN_STATUS_CODE[span.status] },
                                events: [...span.events]
                                    .sort((left, right) => left.at - right.at)
                                    .map((event) => ({
                                        timeUnixNano: toNanos(event.at),
                                        name: event.name,
                                        attributes: toOtlpAttributes(event.attributes),
                                    })),
                            })),
                        },
                    ],
                },
            ],
        };
    }
}
