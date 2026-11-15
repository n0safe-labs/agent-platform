/**
 * One-call reliability summary over the primitives installed by a worker. It is
 * read-only: every component exposes a snapshot, and warnings explain what is
 * degraded right now.
 */

import type { SideEffectStatus } from '../safety/idempotency-ledger';
import type { AdmissionController, AdmissionSnapshot } from './admission';
import type { BreakerSnapshot, CircuitBreaker } from './circuit-breaker';
import type { DeadLetterQueue } from './dead-letter-queue';
import type { EventDedupe } from './event-dedupe';
import type { FailoverSummary, ModelFailover } from './model-failover';
import type { HeartbeatWatchdog } from './heartbeat-watchdog';
import type { JobSideEffectLedger } from './side-effects';
import type { OutboxDepth, ReliableOutbox } from './outbox';
import type { ShutdownSnapshot, GracefulShutdown } from './shutdown';

export interface ReliabilityComponents {
    outbox?: ReliableOutbox;
    deadLetters?: DeadLetterQueue;
    breaker?: CircuitBreaker;
    watchdog?: HeartbeatWatchdog;
    admission?: AdmissionController;
    failover?: ModelFailover;
    ledger?: JobSideEffectLedger;
    shutdown?: GracefulShutdown;
    events?: EventDedupe;
}

export interface ReliabilityStatus {
    ok: boolean;
    warnings: string[];
    generatedAt: number;
    outbox?: OutboxDepth;
    deadLetters?: { size: number; capacity: number; parked: number };
    breaker?: BreakerSnapshot;
    watchdog?: { workers: number; suspect: number; lost: number };
    admission?: AdmissionSnapshot;
    failover?: FailoverSummary;
    ledger?: { entries: number; pending: number; applied: number; failed: number };
    shutdown?: ShutdownSnapshot;
    events?: number;
}

export interface ReliabilityStatusOptions {
    now?: number;
}

export function reliabilityStatus(
    components: ReliabilityComponents,
    options: ReliabilityStatusOptions = {},
): ReliabilityStatus {
    const warnings: string[] = [];
    const status: ReliabilityStatus = {
        ok: true,
        warnings,
        generatedAt: options.now ?? Date.now(),
    };

    if (components.outbox) {
        const depth = components.outbox.depth();
        status.outbox = depth;
        if (depth.dead > 0) warnings.push(`outbox dead messages: ${depth.dead}`);
    }

    if (components.deadLetters) {
        const size = components.deadLetters.size();
        status.deadLetters = {
            size,
            capacity: components.deadLetters.capacity,
            parked: components.deadLetters.parkedCount(),
        };
        if (size > 0) warnings.push(`dead letters parked: ${size}`);
    }

    if (components.breaker) {
        const snapshot = components.breaker.snapshot();
        status.breaker = snapshot;
        if (snapshot.state === 'open') warnings.push('circuit breaker open');
        else if (snapshot.state === 'half-open') warnings.push('circuit breaker half-open');
    }

    if (components.watchdog) {
        const workers = components.watchdog.workers();
        const suspect = workers.filter((worker) => worker.state === 'suspect').length;
        const lost = workers.filter((worker) => worker.state === 'lost').length;
        status.watchdog = { workers: workers.length, suspect, lost };
        if (lost > 0) warnings.push(`lost workers: ${lost}`);
        else if (suspect > 0) warnings.push(`suspect workers: ${suspect}`);
    }

    if (components.admission) status.admission = components.admission.snapshot();

    if (components.failover) {
        const summary = components.failover.summary();
        status.failover = summary;
        if (summary.available === 0) warnings.push('all model providers cooling down');
    }

    if (components.ledger) {
        const counts: Record<SideEffectStatus, number> = components.ledger.counts();
        status.ledger = {
            entries: counts.pending + counts.applied + counts.failed,
            pending: counts.pending,
            applied: counts.applied,
            failed: counts.failed,
        };
        if (counts.failed > 0) warnings.push(`failed side effects: ${counts.failed}`);
    }

    if (components.shutdown) {
        const snapshot = components.shutdown.snapshot();
        status.shutdown = snapshot;
        if (snapshot.phase === 'forced') warnings.push('shutdown forced past deadline');
    }

    if (components.events) status.events = components.events.size();

    status.ok = warnings.length === 0;
    return status;
}
