/**
 * Stuck-tool watchdog: watches the tail of a job's tool calls for identical
 * signatures, consecutive errors and slow calls, then recommends
 * continue/warn/abort. Pure state, injectable thresholds, deterministic.
 */

export type WatchdogVerdict = 'continue' | 'warn' | 'abort';

export interface ToolCallObservation {
    /** Stable signature of tool + arguments; see `toolCallSignature`. */
    signature: string;
    durationMs?: number;
    error?: string | null;
    at?: number;
}

export interface WatchdogThresholds {
    repeatWarn: number;
    repeatAbort: number;
    errorWarn: number;
    errorAbort: number;
    durationWarnMs: number;
    durationAbortMs: number;
    window: number;
}

export interface WatchdogEvaluation {
    verdict: WatchdogVerdict;
    reasons: string[];
    identicalStreak: number;
    consecutiveErrors: number;
}

export const DEFAULT_WATCHDOG_THRESHOLDS: WatchdogThresholds = {
    repeatWarn: 3,
    repeatAbort: 5,
    errorWarn: 2,
    errorAbort: 4,
    durationWarnMs: 120_000,
    durationAbortMs: 600_000,
    window: 20,
};

interface StoredObservation {
    signature: string;
    durationMs: number;
    hasError: boolean;
    at: number;
}

export class StuckToolWatchdog {
    private readonly thresholds: WatchdogThresholds;
    private readonly observations: StoredObservation[] = [];

    constructor(thresholds: Partial<WatchdogThresholds> = {}) {
        this.thresholds = { ...DEFAULT_WATCHDOG_THRESHOLDS, ...thresholds };
        if (this.thresholds.repeatAbort < this.thresholds.repeatWarn) {
            throw new Error('repeatAbort must be >= repeatWarn');
        }
        if (this.thresholds.errorAbort < this.thresholds.errorWarn) {
            throw new Error('errorAbort must be >= errorWarn');
        }
    }

    record(observation: ToolCallObservation): WatchdogEvaluation {
        if (typeof observation.signature !== 'string' || observation.signature.length === 0) {
            throw new Error('tool call signature must be a non-empty string');
        }
        this.observations.push({
            signature: observation.signature,
            durationMs: Math.max(0, observation.durationMs ?? 0),
            hasError: typeof observation.error === 'string' && observation.error.length > 0,
            at: observation.at ?? 0,
        });
        while (this.observations.length > this.thresholds.window) this.observations.shift();
        return this.evaluate();
    }

    evaluate(): WatchdogEvaluation {
        const latest = this.observations.at(-1);
        if (!latest) return { verdict: 'continue', reasons: [], identicalStreak: 0, consecutiveErrors: 0 };

        let identicalStreak = 0;
        for (let i = this.observations.length - 1; i >= 0; i -= 1) {
            if (this.observations[i].signature !== latest.signature) break;
            identicalStreak += 1;
        }

        let consecutiveErrors = 0;
        for (let i = this.observations.length - 1; i >= 0; i -= 1) {
            if (!this.observations[i].hasError) break;
            consecutiveErrors += 1;
        }

        const slowest = this.observations.reduce((max, item) => Math.max(max, item.durationMs), 0);
        const reasons: string[] = [];
        let verdict: WatchdogVerdict = 'continue';

        const abort = (reason: string) => {
            reasons.push(reason);
            verdict = 'abort';
        };
        const warn = (reason: string) => {
            reasons.push(reason);
            if (verdict === 'continue') verdict = 'warn';
        };

        if (identicalStreak >= this.thresholds.repeatAbort) abort(`identical-call-streak:${identicalStreak}`);
        else if (identicalStreak >= this.thresholds.repeatWarn) warn(`identical-call-streak:${identicalStreak}`);

        if (consecutiveErrors >= this.thresholds.errorAbort) abort(`consecutive-errors:${consecutiveErrors}`);
        else if (consecutiveErrors >= this.thresholds.errorWarn) warn(`consecutive-errors:${consecutiveErrors}`);

        if (slowest >= this.thresholds.durationAbortMs) abort(`tool-duration-ms:${slowest}`);
        else if (slowest >= this.thresholds.durationWarnMs) warn(`tool-duration-ms:${slowest}`);

        return { verdict, reasons, identicalStreak, consecutiveErrors };
    }

    snapshot(): WatchdogEvaluation {
        return this.evaluate();
    }
}

/** Deterministic, order-insensitive signature for a tool call. */
export function toolCallSignature(tool: string, args: unknown): string {
    return `${tool}:${stableSerialize(args)}`.slice(0, 200);
}

function stableSerialize(value: unknown, depth = 0): string {
    if (depth > 4) return '"[deep]"';
    if (value === null) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value) ?? '"[undefined]"';
    if (Array.isArray(value)) {
        return `[${value.slice(0, 50).map((item) => stableSerialize(item, depth + 1)).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .slice(0, 50)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item, depth + 1)}`).join(',')}}`;
}
