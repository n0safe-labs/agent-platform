import { describe, expect, it } from 'vitest';
import { detectFlakyChecks, type CheckOutcome } from './flaky-checks';

const at = (hour: number): string => `2026-01-01T${String(hour).padStart(2, '0')}:00:00.000Z`;

const outcome = (patch: Partial<CheckOutcome> & Pick<CheckOutcome, 'name' | 'status' | 'runId'>): CheckOutcome => ({
    jobId: `job-${patch.runId}`,
    repository: 'acme/web',
    at: at(Number(patch.runId.replace(/\D/g, '')) % 24 || 1),
    ...patch,
});

describe('detectFlakyChecks', () => {
    it('flags a check that both passed and failed and counts the alternations', () => {
        const report = detectFlakyChecks([
            outcome({ name: 'login works', status: 'pass', runId: 'r1' }),
            outcome({ name: 'login works', status: 'fail', runId: 'r2' }),
            outcome({ name: 'login works', status: 'pass', runId: 'r3' }),
            outcome({ name: 'checkout works', status: 'fail', runId: 'r1' }),
            outcome({ name: 'checkout works', status: 'fail', runId: 'r2' }),
        ]);
        expect(report.available).toBe(true);
        expect(report.runs).toBe(3);
        expect(report.flakyCount).toBe(1);
        expect(report.checks[0]).toMatchObject({
            name: 'login works',
            runs: 3,
            passes: 2,
            fails: 1,
            skips: 0,
            flips: 2,
            verdict: 'flaky',
            confidence: 'medium',
            repositories: ['acme/web'],
        });
        expect(report.checks[1]).toMatchObject({ name: 'checkout works', passes: 0, fails: 2, flips: 0, verdict: 'repeated-failure' });
    });

    it('raises confidence for a long alternating history and ignores skips in the sequence', () => {
        const report = detectFlakyChecks([
            outcome({ name: 'flaky', status: 'pass', runId: 'r1' }),
            outcome({ name: 'flaky', status: 'fail', runId: 'r2' }),
            outcome({ name: 'flaky', status: 'pass', runId: 'r3' }),
            outcome({ name: 'flaky', status: 'fail', runId: 'r4' }),
            outcome({ name: 'skipped', status: 'pass', runId: 'r1' }),
            outcome({ name: 'skipped', status: 'skipped', runId: 'r2' }),
            outcome({ name: 'skipped', status: 'fail', runId: 'r3' }),
        ]);
        const flaky = report.checks.find((check) => check.name === 'flaky');
        expect(flaky).toMatchObject({ flips: 3, verdict: 'flaky', confidence: 'high' });
        const skipped = report.checks.find((check) => check.name === 'skipped');
        expect(skipped).toMatchObject({ passes: 1, fails: 1, skips: 1, flips: 1, verdict: 'flaky' });
    });

    it('does not call a one-off failure flaky, and keeps a single run out of the report', () => {
        const report = detectFlakyChecks([
            outcome({ name: 'once', status: 'fail', runId: 'r1' }),
            outcome({ name: 'once', status: 'pass', runId: 'r2' }),
            outcome({ name: 'stable', status: 'pass', runId: 'r1' }),
            outcome({ name: 'stable', status: 'pass', runId: 'r2' }),
            outcome({ name: 'lonely', status: 'fail', runId: 'r1' }),
        ]);
        expect(report.checks.find((check) => check.name === 'lonely')).toBeUndefined();
        expect(report.checks.find((check) => check.name === 'stable')).toMatchObject({ verdict: 'stable', confidence: 'low' });
        expect(report.checks.find((check) => check.name === 'once')).toMatchObject({ verdict: 'flaky', flips: 1 });
    });

    it('explains why it cannot compare and keeps only the newest outcome per run and name', () => {
        const single = detectFlakyChecks([outcome({ name: 'a', status: 'fail', runId: 'r1' })]);
        expect(single.available).toBe(false);
        expect(single.reason).toMatch(/at least 2 runs/);
        expect(detectFlakyChecks([])).toMatchObject({ available: false, checks: [], flakyCount: 0 });

        const report = detectFlakyChecks([
            outcome({ name: 'dup', status: 'fail', runId: 'r1', at: at(1) }),
            outcome({ name: 'dup', status: 'pass', runId: 'r1', at: at(2) }),
            outcome({ name: 'dup', status: 'fail', runId: 'r2', at: at(3) }),
        ]);
        expect(report.checks[0]).toMatchObject({ runs: 2, passes: 1, fails: 1, verdict: 'flaky' });
    });

    it('returns a window from the outcomes', () => {
        const report = detectFlakyChecks([
            outcome({ name: 'a', status: 'pass', runId: 'r1', at: at(1) }),
            outcome({ name: 'a', status: 'fail', runId: 'r2', at: at(5) }),
        ]);
        expect(report.window).toEqual({ from: at(1), to: at(5) });
    });
});
