/**
 * Tool execution timeout/heartbeat contract.
 *
 * The monitor records start/heartbeat/finish events against an injected clock
 * and reports calls that have not heartbeated within their timeout. It does not
 * kill work; `expire` marks stuck records timed-out so the caller can act.
 */

import { randomUUID } from 'node:crypto';
import type { Clock } from '@/modules/agent-jobs/safety/capability-token';

export type ExecutionStatus = 'running' | 'succeeded' | 'failed' | 'timed-out';

export interface ExecutionRecord {
    id: string;
    tool: string;
    jobId: string;
    startedAt: number;
    lastHeartbeatAt: number;
    timeoutMs: number;
    status: ExecutionStatus;
    finishedAt?: number;
}

export interface StartExecutionInput {
    /** Stable id, or a generated UUID when omitted. */
    id?: string;
    tool: string;
    jobId: string;
    timeoutMs?: number;
}

export interface HeartbeatMonitorOptions {
    clock?: Clock;
    /** Used when `start` omits timeoutMs. Defaults to 60 seconds. */
    defaultTimeoutMs?: number;
    /** Bounded live record count. Defaults to 1,000. */
    maxRecords?: number;
}

export class HeartbeatMonitor {
    private readonly clock: Clock;
    private readonly defaultTimeoutMs: number;
    private readonly maxRecords: number;
    private readonly records = new Map<string, ExecutionRecord>();

    constructor(options: HeartbeatMonitorOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.defaultTimeoutMs = positiveInteger(options.defaultTimeoutMs ?? 60_000, 'defaultTimeoutMs');
        this.maxRecords = positiveInteger(options.maxRecords ?? 1_000, 'maxRecords');
    }

    start(input: StartExecutionInput): ExecutionRecord {
        assertNonEmpty(input.tool, 'tool');
        assertNonEmpty(input.jobId, 'jobId');
        const timeoutMs = input.timeoutMs === undefined ? this.defaultTimeoutMs : positiveInteger(input.timeoutMs, 'timeoutMs');
        const id = input.id ?? randomUUID();
        if (this.records.has(id)) throw new Error(`execution already started: ${id}`);

        const now = this.clock();
        const record: ExecutionRecord = {
            id,
            tool: input.tool,
            jobId: input.jobId,
            startedAt: now,
            lastHeartbeatAt: now,
            timeoutMs,
            status: 'running',
        };
        this.records.set(id, record);
        this.prune();
        return { ...record };
    }

    heartbeat(id: string): ExecutionRecord {
        const record = this.require(id);
        if (record.status !== 'running') throw new Error(`execution ${id} is not running`);
        record.lastHeartbeatAt = this.clock();
        return { ...record };
    }

    finish(id: string, status: Exclude<ExecutionStatus, 'running'> = 'succeeded'): ExecutionRecord {
        const record = this.require(id);
        if (record.status !== 'running') throw new Error(`execution ${id} is already ${record.status}`);
        record.status = status;
        record.finishedAt = this.clock();
        return { ...record };
    }

    /** Running calls whose last heartbeat is at or past their timeout. */
    stuck(now = this.clock()): ExecutionRecord[] {
        return [...this.records.values()]
            .filter((record) => record.status === 'running' && now - record.lastHeartbeatAt >= record.timeoutMs)
            .sort((left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id))
            .map((record) => ({ ...record }));
    }

    isStuck(id: string, now = this.clock()): boolean {
        const record = this.require(id);
        return record.status === 'running' && now - record.lastHeartbeatAt >= record.timeoutMs;
    }

    /** Mark every stuck call timed-out and return the updated records. */
    expire(now = this.clock()): ExecutionRecord[] {
        const expired = this.stuck(now);
        for (const record of expired) {
            const stored = this.records.get(record.id);
            if (!stored || stored.status !== 'running') continue;
            stored.status = 'timed-out';
            stored.finishedAt = now;
            record.status = 'timed-out';
            record.finishedAt = now;
        }
        return expired;
    }

    get(id: string): ExecutionRecord | undefined {
        const record = this.records.get(id);
        return record ? { ...record } : undefined;
    }

    list(): ExecutionRecord[] {
        return [...this.records.values()]
            .sort((left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id))
            .map((record) => ({ ...record }));
    }

    size(): number {
        return this.records.size;
    }

    private require(id: string): ExecutionRecord {
        const record = this.records.get(id);
        if (!record) throw new Error(`unknown execution: ${id}`);
        return record;
    }

    private prune(): void {
        while (this.records.size > this.maxRecords) {
            const oldestFinished = [...this.records.values()].find((record) => record.status !== 'running');
            const oldest = oldestFinished ?? this.records.values().next().value;
            if (!oldest) return;
            this.records.delete(oldest.id);
        }
    }
}

function positiveInteger(value: number, name: string): number {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
}

function assertNonEmpty(value: string, name: string): void {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`${name} must be a non-empty string`);
}
