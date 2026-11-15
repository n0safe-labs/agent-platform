/**
 * Append-only in-memory audit ledger with bounded retention.
 *
 * Every entry is redacted before storage: the ledger drops secret-shaped
 * object keys, scrubs known secret patterns, and runs an injected redactor
 * (typically the scoped secrets broker) over the result. Records are returned
 * as copies; there is no update or delete API besides retention eviction.
 */

import { redactObject } from '@/core/agent-runtime/utils/redaction';
import type { Clock } from '@/modules/agent-jobs/safety/capability-token';
import { redactSecrets as redactPatternSecrets } from '@/modules/agent-jobs/safety/redaction';

export const AUDIT_OUTCOMES = ['allowed', 'denied', 'needs-approval', 'cached', 'dry-run', 'error'] as const;

export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export interface AuditEntry {
    jobId: string;
    projectId: string;
    tool: string;
    outcome: AuditOutcome;
    reason?: string;
    actor?: string;
    role?: string;
    durationMs?: number;
    /** Serialized (bounded) after deep redaction. */
    detail?: unknown;
}

export interface AuditRecord {
    seq: number;
    at: number;
    jobId: string;
    projectId: string;
    tool: string;
    outcome: AuditOutcome;
    reason?: string;
    actor?: string;
    role?: string;
    durationMs?: number;
    detail?: string;
}

export interface AuditFilter {
    jobId?: string;
    projectId?: string;
    tool?: string;
    outcome?: AuditOutcome;
    sinceSeq?: number;
    /** Keep only the last N matching records. */
    limit?: number;
}

export interface AuditLedgerOptions {
    clock?: Clock;
    maxRecords?: number;
    maxDetailChars?: number;
    /** Additional redaction, e.g. `(text) => secretsBroker.redact(text)`. */
    redactor?: (text: string) => string;
}

export class AuditLedger {
    private readonly clock: Clock;
    private readonly maxRecords: number;
    private readonly maxDetailChars: number;
    private readonly redactor: (text: string) => string;
    private readonly records: AuditRecord[] = [];
    private nextSeq = 1;

    constructor(options: AuditLedgerOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.maxRecords = positiveInteger(options.maxRecords ?? 1_000, 'maxRecords');
        this.maxDetailChars = positiveInteger(options.maxDetailChars ?? 4_000, 'maxDetailChars');
        this.redactor = options.redactor ?? ((text) => text);
    }

    append(entry: AuditEntry): AuditRecord {
        if (typeof entry.tool !== 'string' || entry.tool.length === 0) throw new Error('audit entry needs a tool');
        if (typeof entry.jobId !== 'string') throw new Error('audit entry jobId must be a string');
        if (typeof entry.projectId !== 'string') throw new Error('audit entry projectId must be a string');
        if (!AUDIT_OUTCOMES.includes(entry.outcome)) throw new Error(`audit outcome is invalid: ${String(entry.outcome)}`);
        if (entry.durationMs !== undefined && (typeof entry.durationMs !== 'number' || !Number.isFinite(entry.durationMs))) {
            throw new Error('audit durationMs must be a finite number');
        }

        const record: AuditRecord = {
            seq: this.nextSeq++,
            at: this.clock(),
            jobId: entry.jobId,
            projectId: entry.projectId,
            tool: entry.tool,
            outcome: entry.outcome,
            reason: entry.reason === undefined ? undefined : this.scrub(entry.reason, 1_000),
            actor: entry.actor === undefined ? undefined : this.scrub(entry.actor, 200),
            role: entry.role === undefined ? undefined : this.scrub(entry.role, 200),
            durationMs: entry.durationMs,
            detail: entry.detail === undefined ? undefined : this.scrub(serializeDetail(entry.detail), this.maxDetailChars),
        };

        this.records.push(record);
        while (this.records.length > this.maxRecords) this.records.shift();
        return { ...record };
    }

    list(filter: AuditFilter = {}): AuditRecord[] {
        let matches = this.records.filter((record) => {
            if (filter.jobId !== undefined && record.jobId !== filter.jobId) return false;
            if (filter.projectId !== undefined && record.projectId !== filter.projectId) return false;
            if (filter.tool !== undefined && record.tool !== filter.tool) return false;
            if (filter.outcome !== undefined && record.outcome !== filter.outcome) return false;
            if (filter.sinceSeq !== undefined && record.seq < filter.sinceSeq) return false;
            return true;
        });

        if (filter.limit !== undefined) {
            if (!Number.isInteger(filter.limit) || filter.limit < 0) throw new Error('audit limit must be a non-negative integer');
            matches = matches.slice(Math.max(0, matches.length - filter.limit));
        }

        return matches.map((record) => ({ ...record }));
    }

    size(): number {
        return this.records.length;
    }

    lastSeq(): number {
        return this.nextSeq - 1;
    }

    private scrub(text: string, maxChars: number): string {
        let output = text;
        try {
            output = this.redactor(output);
        } catch {
            // A broken redactor must not turn into an unredacted audit record.
        }
        return redactPatternSecrets(output).text.slice(0, maxChars);
    }
}

function serializeDetail(value: unknown): string {
    try {
        const redacted = redactObject(value);
        const json = JSON.stringify(redacted);
        return json ?? String(redacted);
    } catch {
        return '[unserializable]';
    }
}

function positiveInteger(value: number, name: string): number {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
}
