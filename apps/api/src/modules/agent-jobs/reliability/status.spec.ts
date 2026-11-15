import { describe, expect, it } from 'vitest';
import { AdmissionController } from './admission';
import { CircuitBreaker } from './circuit-breaker';
import { DeadLetterQueue } from './dead-letter-queue';
import { EventDedupe } from './event-dedupe';
import { HeartbeatWatchdog } from './heartbeat-watchdog';
import { ModelFailover } from './model-failover';
import { ReliableOutbox } from './outbox';
import { GracefulShutdown } from './shutdown';
import { JobSideEffectLedger } from './side-effects';
import { reliabilityStatus } from './status';

function clock(now: number) {
    return () => now;
}

describe('reliabilityStatus', () => {
    it('reports ok with no components', () => {
        expect(reliabilityStatus({}, { now: 42 })).toEqual({
            ok: true,
            warnings: [],
            generatedAt: 42,
        });
    });

    it('summarizes healthy primitives without warnings', () => {
        const status = reliabilityStatus(
            {
                outbox: new ReliableOutbox({ clock: clock(1_000) }),
                deadLetters: new DeadLetterQueue({ clock: clock(1_000) }),
                breaker: new CircuitBreaker({ clock: clock(1_000) }),
                watchdog: new HeartbeatWatchdog({ clock: clock(1_000), suspectAfterMs: 100, lostAfterMs: 300 }),
                admission: new AdmissionController(),
                failover: new ModelFailover({ clock: clock(1_000), targets: [{ provider: 'p', model: 'm' }] }),
                ledger: new JobSideEffectLedger({ clock: clock(1_000) }),
                shutdown: new GracefulShutdown({ clock: clock(1_000) }),
                events: new EventDedupe({ clock: clock(1_000) }),
            },
            { now: 1_000 },
        );

        expect(status.ok).toBe(true);
        expect(status.warnings).toEqual([]);
        expect(status.outbox).toEqual({ pending: 0, inflight: 0, acked: 0, dead: 0, total: 0 });
        expect(status.deadLetters).toEqual({ size: 0, capacity: 1_000, parked: 0 });
        expect(status.breaker).toMatchObject({ state: 'closed', retryAfterMs: 0 });
        expect(status.watchdog).toEqual({ workers: 0, suspect: 0, lost: 0 });
        expect(status.admission).toMatchObject({ admitted: 0, rejected: 0 });
        expect(status.failover).toEqual({ total: 1, available: 1, cooling: 0, minRetryAfterMs: 0 });
        expect(status.ledger).toEqual({ entries: 0, pending: 0, applied: 0, failed: 0 });
        expect(status.shutdown).toMatchObject({ phase: 'running', accepting: true });
        expect(status.events).toBe(0);
    });

    it('flags every degraded component with a warning', () => {
        const outbox = new ReliableOutbox({ clock: clock(1_000), maxAttempts: 1 });
        const published = outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: 1 });
        outbox.claim();
        outbox.fail(published.status === 'enqueued' ? published.message.id : '', { error: 'boom' });

        const deadLetters = new DeadLetterQueue({ clock: clock(1_000) });
        deadLetters.enqueue({ topic: 'jobs', payload: 1, reason: 'max-attempts' });

        const breaker = new CircuitBreaker({ clock: clock(1_000), failureThreshold: 1 });
        breaker.recordFailure();

        const watchdog = new HeartbeatWatchdog({ clock: clock(1_000), suspectAfterMs: 10, lostAfterMs: 20 });
        watchdog.beat('w', 900);

        const failover = new ModelFailover({
            clock: clock(1_000),
            targets: [{ provider: 'p', model: 'm' }],
            cooldownMs: 1_000,
        });
        failover.recordFailure({ provider: 'p', model: 'm' }, 'server');

        const ledger = new JobSideEffectLedger({ clock: clock(1_000) });
        ledger.begin('job', 'comment', { id: 1 });
        ledger.markFailed('job', 'comment', { id: 1 }, 'network');

        const shutdown = new GracefulShutdown({ clock: clock(1_000), drainTimeoutMs: 10, checkpointTimeoutMs: 10 });
        shutdown.begin();
        shutdown.arrive();
        shutdown.force();

        const status = reliabilityStatus(
            { outbox, deadLetters, breaker, watchdog, failover, ledger, shutdown },
            { now: 1_000 },
        );

        expect(status.ok).toBe(false);
        expect(status.warnings).toEqual([
            'outbox dead messages: 1',
            'dead letters parked: 1',
            'circuit breaker open',
            'lost workers: 1',
            'all model providers cooling down',
            'failed side effects: 1',
            'shutdown forced past deadline',
        ]);
        expect(status.outbox?.dead).toBe(1);
        expect(status.deadLetters?.parked).toBe(1);
        expect(status.breaker?.state).toBe('open');
        expect(status.watchdog).toEqual({ workers: 1, suspect: 0, lost: 1 });
        expect(status.failover).toMatchObject({ available: 0, cooling: 1 });
        expect(status.ledger).toEqual({ entries: 1, pending: 0, applied: 0, failed: 1 });
        expect(status.shutdown?.forced).toBe(true);
    });

    it('warns on suspects and half-open breakers', () => {
        let now = 1_000;
        const watchdog = new HeartbeatWatchdog({ clock: () => now, suspectAfterMs: 10, lostAfterMs: 100 });
        watchdog.beat('w', 950);

        const breaker = new CircuitBreaker({
            clock: () => now,
            failureThreshold: 1,
            cooldownMs: 10,
            halfOpenMaxCalls: 1,
        });
        breaker.recordFailure();
        now += 10;
        breaker.allow();

        const status = reliabilityStatus({ watchdog, breaker }, { now });
        expect(status.warnings).toEqual(['circuit breaker half-open', 'suspect workers: 1']);
    });
});
