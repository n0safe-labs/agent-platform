import { describe, expect, it } from 'vitest';
import { escapeLabelValue, formatNumber, normalizeSnapshot, renderMetrics, type RawMetricsSnapshot } from './metrics';

const raw = (patch: Partial<RawMetricsSnapshot> = {}): RawMetricsSnapshot => ({
    now: new Date('2026-01-01T00:05:00.000Z'),
    uptimeSeconds: 300,
    jobsByState: [
        { state: 'QUEUED', total: 2 },
        { state: 'RUNNING', total: 1 },
        { state: 'SUCCEEDED', total: 3 },
    ],
    queued: { total: 2, oldestCreatedAt: new Date('2026-01-01T00:04:30.000Z') },
    finished: [{ state: 'SUCCEEDED', total: 1 }],
    events: [{ type: 'tool.started', total: 7 }],
    costs: { usd: 0.012345, input: 1000, output: 250, cached: 0 },
    schedules: { enabled: 4, due: 1 },
    schedulerEnabled: true,
    runtime: { name: 'docker', up: true },
    ...patch,
});

const expected = `# HELP agent_jobs_state Agent jobs by lifecycle state.
# TYPE agent_jobs_state gauge
agent_jobs_state{state="QUEUED"} 2
agent_jobs_state{state="SCHEDULING"} 0
agent_jobs_state{state="PROVISIONING"} 0
agent_jobs_state{state="STARTING"} 0
agent_jobs_state{state="RUNNING"} 1
agent_jobs_state{state="WAITING_FOR_INPUT"} 0
agent_jobs_state{state="VALIDATING"} 0
agent_jobs_state{state="PUBLISHING"} 0
agent_jobs_state{state="SUCCEEDED"} 3
agent_jobs_state{state="FAILED"} 0
agent_jobs_state{state="CANCELLED"} 0
agent_jobs_state{state="TIMED_OUT"} 0
agent_jobs_state{state="CLEANING_UP"} 0
# HELP agent_jobs_queued Claimable jobs waiting for a worker (paused jobs excluded).
# TYPE agent_jobs_queued gauge
agent_jobs_queued 2
# HELP agent_jobs_oldest_queued_age_seconds Age of the oldest claimable queued job in seconds (0 when none).
# TYPE agent_jobs_oldest_queued_age_seconds gauge
agent_jobs_oldest_queued_age_seconds 30
# HELP agent_jobs_finished_total Jobs that reached a terminal state since this process started.
# TYPE agent_jobs_finished_total counter
agent_jobs_finished_total{outcome="succeeded"} 1
agent_jobs_finished_total{outcome="failed"} 0
agent_jobs_finished_total{outcome="cancelled"} 0
agent_jobs_finished_total{outcome="timed_out"} 0
# HELP agent_jobs_tool_calls_total Agent tool calls since this process started.
# TYPE agent_jobs_tool_calls_total counter
agent_jobs_tool_calls_total 7
# HELP agent_jobs_steps_total Completed agent turns since this process started.
# TYPE agent_jobs_steps_total counter
agent_jobs_steps_total 0
# HELP agent_jobs_cost_usd_total Recorded model cost in USD across all jobs (unpriced jobs excluded).
# TYPE agent_jobs_cost_usd_total gauge
agent_jobs_cost_usd_total 0.012345
# HELP agent_jobs_tokens_total Recorded model tokens across all jobs.
# TYPE agent_jobs_tokens_total gauge
agent_jobs_tokens_total{direction="input"} 1000
agent_jobs_tokens_total{direction="output"} 250
agent_jobs_tokens_total{direction="cached"} 0
# HELP agent_schedules_enabled Enabled schedules.
# TYPE agent_schedules_enabled gauge
agent_schedules_enabled 4
# HELP agent_schedules_due Enabled schedules whose next run is due.
# TYPE agent_schedules_due gauge
agent_schedules_due 1
# HELP agent_scheduler_enabled Whether the job scheduler runs on this controller (AGENT_ENABLED).
# TYPE agent_scheduler_enabled gauge
agent_scheduler_enabled 1
# HELP agent_runtime_up Whether the worker runtime health probe answered OK (1) or not (0).
# TYPE agent_runtime_up gauge
agent_runtime_up{runtime="docker"} 1
# HELP agent_api_uptime_seconds Seconds since this API process started.
# TYPE agent_api_uptime_seconds gauge
agent_api_uptime_seconds 300
`;

describe('renderMetrics', () => {
    it('renders the full exposition document deterministically', () => {
        const output = renderMetrics(normalizeSnapshot(raw()));
        expect(output).toBe(expected);
        // Byte-for-byte stable across runs: nothing time- or insertion-order dependent.
        expect(renderMetrics(normalizeSnapshot(raw()))).toBe(output);
    });

    it('emits every bounded series as 0 when nothing happened', () => {
        const output = renderMetrics(
            normalizeSnapshot(
                raw({ jobsByState: [], queued: { total: null, oldestCreatedAt: null }, finished: [], events: [], costs: { usd: null, input: null, output: null, cached: null }, schedules: { enabled: null, due: null }, schedulerEnabled: false, runtime: { name: 'fake', up: false } }),
            ),
        );
        expect(output).toContain('agent_jobs_state{state="QUEUED"} 0');
        expect(output).toContain('agent_jobs_queued 0');
        expect(output).toContain('agent_jobs_oldest_queued_age_seconds 0');
        expect(output).toContain('agent_jobs_cost_usd_total 0');
        expect(output).toContain('agent_scheduler_enabled 0');
        expect(output).toContain('agent_runtime_up{runtime="fake"} 0');
        expect(output.endsWith('\n')).toBe(true);
    });

    it('never lets a hostile runtime name break the exposition format', () => {
        const output = renderMetrics(normalizeSnapshot(raw({ runtime: { name: 'evil"}\nagent_jobs_queued 999\n# \\', up: true } })));
        expect(output).toContain('agent_runtime_up{runtime="evil\\"}\\nagent_jobs_queued 999\\n# \\\\"} 1');
        // The injected text stayed inside the quoted label: the real queued series is untouched.
        expect(output.split('\n').filter((line) => line.startsWith('agent_jobs_queued '))).toEqual(['agent_jobs_queued 2']);
    });
});

describe('escapeLabelValue', () => {
    it('escapes the three characters the format requires', () => {
        expect(escapeLabelValue('a\\b"c\nd')).toBe('a\\\\b\\"c\\nd');
        expect(escapeLabelValue('owner/name#1')).toBe('owner/name#1');
    });
});

describe('formatNumber', () => {
    it('never uses exponent notation and trims trailing zeros', () => {
        expect(formatNumber(0)).toBe('0');
        expect(formatNumber(3)).toBe('3');
        expect(formatNumber(1.5)).toBe('1.5');
        expect(formatNumber(12.3456)).toBe('12.346');
        expect(formatNumber(0.0000001, 6)).toBe('0');
        expect(formatNumber(Number.NaN)).toBe('0');
    });
});
