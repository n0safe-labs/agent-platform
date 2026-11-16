/**
 * The runtime-safeguard card the native agent keeps updated (arguments repaired, large outputs summarised, model
 * downgraded for a cheap phase, a failure-memory warning injected, the test-fix loop). This module validates the card's
 * fenced payload from the job's events and reduces it to counts for telemetry, so the dashboard and the metrics agree.
 */

export const RUNTIME_FEATURES_KEY = 'runtime-features';
export const RUNTIME_FEATURES_EVENT = 'agent.runtime_features';
export const RUNTIME_FEATURES_FENCE = /```agent-runtime-features\s*\n([\s\S]*?)```/;
const MAX_REPAIRS = 20;
const MAX_SUMMARIES = 10;
const MAX_DOWNGRADES = 5;
const MAX_FAILURES = 10;

export interface RuntimeRepair {
    tool: string;
    field: string;
    kind: string;
    from?: string;
    to?: string;
    step?: number;
}

export interface RuntimeSummary {
    tool: string;
    chars: number;
    lines: number;
    errors: number;
    rawPath?: string;
    step?: number;
}

export interface RuntimeDowngrade {
    phase: string | null;
    from: string;
    to: string;
    reason: string;
    step?: number;
}

export interface RuntimeFailureWarning {
    ids: string[];
    reasons?: string[];
    step?: number;
}

export interface RuntimeTestFix {
    triggered: boolean;
    remaining: number;
    commands?: string[];
    step?: number;
}

export interface RuntimeFeaturePayload {
    repairs: RuntimeRepair[];
    summaries: RuntimeSummary[];
    downgrades: RuntimeDowngrade[];
    failures: RuntimeFailureWarning[];
    testFix?: RuntimeTestFix;
}

export interface RuntimeFeatureSummary {
    /** True when any safeguard left a trace. */
    any: boolean;
    repairs: number;
    summaries: number;
    downgrades: number;
    failureWarnings: number;
    /** The distinct cheap models a run actually switched to, for a cost report. */
    downgradedTo: string[];
    /** `null` when the loop never ran targeted checks. */
    testFix: RuntimeTestFix | null;
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);

function repairsOf(value: unknown): RuntimeRepair[] {
    if (!Array.isArray(value)) return [];
    const out: RuntimeRepair[] = [];
    for (const entry of value) {
        const row = entry as Record<string, unknown> | null;
        const tool = text(row?.tool, 80);
        if (!tool) continue;
        const step = count(row?.step);
        for (const field of Array.isArray(row?.repairs) ? row.repairs : []) {
            const repair = field as Record<string, unknown> | null;
            out.push({ tool, field: text(repair?.field, 80), kind: text(repair?.kind, 40), ...(text(repair?.from, 80) ? { from: text(repair?.from, 80) } : {}), ...(text(repair?.to, 80) ? { to: text(repair?.to, 80) } : {}), ...(step ? { step } : {}) });
        }
        if (!Array.isArray(row?.repairs) || !row.repairs.length) out.push({ tool, field: '', kind: '', ...(step ? { step } : {}) });
    }
    return out.slice(-MAX_REPAIRS);
}

function summariesOf(value: unknown): RuntimeSummary[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((entry) => {
            const row = entry as Record<string, unknown> | null;
            return {
                tool: text(row?.tool, 80),
                chars: count(row?.chars),
                lines: count(row?.lines),
                errors: count(row?.errors),
                ...(text(row?.rawPath, 300) ? { rawPath: text(row?.rawPath, 300) } : {}),
                ...(count(row?.step) ? { step: count(row?.step) } : {}),
            };
        })
        .filter((summary) => summary.tool)
        .slice(-MAX_SUMMARIES);
}

function downgradesOf(value: unknown): RuntimeDowngrade[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((entry) => {
            const row = entry as Record<string, unknown> | null;
            return { phase: text(row?.phase, 40) || null, from: text(row?.from, 200), to: text(row?.to, 200), reason: text(row?.reason, 200), ...(count(row?.step) ? { step: count(row?.step) } : {}) };
        })
        .filter((downgrade) => downgrade.to)
        .slice(-MAX_DOWNGRADES);
}

function failuresOf(value: unknown): RuntimeFailureWarning[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((entry) => {
            const row = entry as Record<string, unknown> | null;
            const ids = (Array.isArray(row?.ids) ? row.ids : []).filter((id): id is string => typeof id === 'string').slice(0, 5);
            const reasons = (Array.isArray(row?.reasons) ? row.reasons : []).filter((reason): reason is string => typeof reason === 'string').slice(0, 5);
            return { ids, ...(reasons.length ? { reasons } : {}), ...(count(row?.step) ? { step: count(row?.step) } : {}) };
        })
        .filter((failure) => failure.ids.length)
        .slice(-MAX_FAILURES);
}

function testFixOf(value: unknown): RuntimeTestFix | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const row = value as Record<string, unknown>;
    return {
        triggered: row.triggered === true,
        remaining: count(row.remaining),
        commands: (Array.isArray(row.commands) ? row.commands : []).filter((command): command is string => typeof command === 'string').slice(0, 5),
    };
}

function payloadOf(raw: unknown): RuntimeFeaturePayload | null {
    if (!raw || typeof raw !== 'object') return null;
    const row = raw as Record<string, unknown>;
    const payload: RuntimeFeaturePayload = { repairs: repairsOf(row.repairs), summaries: summariesOf(row.summaries), downgrades: downgradesOf(row.downgrades), failures: failuresOf(row.failures) };
    const testFix = testFixOf(row.testFix);
    if (testFix) payload.testFix = testFix;
    return payload;
}

/** The fenced payload of a runtime card, validated and bounded; null when the card is not one or has nothing in it. */
export function parseRuntimeFeatures(body: unknown): RuntimeFeaturePayload | null {
    const match = RUNTIME_FEATURES_FENCE.exec(typeof body === 'string' ? body : '');
    if (!match) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(match[1] ?? '');
    } catch {
        return null;
    }
    const payload = payloadOf(parsed);
    if (!payload) return null;
    const any = payload.repairs.length || payload.summaries.length || payload.downgrades.length || payload.failures.length || payload.testFix;
    return any ? payload : null;
}

type JobEventLike = { type?: string; payload?: Record<string, unknown> | null };

/** The card itself out of one event (`payload.card`), or out of `agent.present`-style events. */
function cardOf(event: JobEventLike): Record<string, unknown> | null {
    const payload = event.payload;
    if (!payload || typeof payload !== 'object') return null;
    const card = payload.card;
    return card && typeof card === 'object' ? (card as Record<string, unknown>) : (payload as Record<string, unknown>);
}

/** Every runtime-safeguard card in the event stream, newest last (a later card replaces the earlier ones). */
export function runtimeFeatureCards(events: readonly JobEventLike[]): RuntimeFeaturePayload[] {
    const out: RuntimeFeaturePayload[] = [];
    for (const event of events) {
        const card = cardOf(event);
        if (!card || card.key !== RUNTIME_FEATURES_KEY) continue;
        const payload = parseRuntimeFeatures(card.body);
        if (payload) out.push(payload);
    }
    return out;
}

/** Counts for a job's telemetry: the whole run's safeguards, from the latest card plus every earlier switch. */
export function summarizeRuntimeFeatures(events: readonly JobEventLike[]): RuntimeFeatureSummary {
    const cards = runtimeFeatureCards(events);
    if (!cards.length) return { any: false, repairs: 0, summaries: 0, downgrades: 0, failureWarnings: 0, downgradedTo: [], testFix: null };
    const latest = cards[cards.length - 1]!;
    const downgrades = new Map<string, RuntimeDowngrade>();
    for (const card of cards) for (const downgrade of card.downgrades) downgrades.set(`${downgrade.phase ?? ''}:${downgrade.to}`, downgrade);
    return {
        any: true,
        repairs: latest.repairs.length,
        summaries: latest.summaries.length,
        downgrades: downgrades.size,
        failureWarnings: latest.failures.length,
        downgradedTo: [...new Set([...downgrades.values()].map((downgrade) => downgrade.to))],
        testFix: latest.testFix ?? null,
    };
}

/** One event payload for the job's stream, or null when there is nothing to record. */
export function runtimeFeatureEvent(events: readonly JobEventLike[]): { type: string; payload: RuntimeFeatureSummary } | null {
    const summary = summarizeRuntimeFeatures(events);
    return summary.any ? { type: RUNTIME_FEATURES_EVENT, payload: summary } : null;
}
