import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobEvent } from '@/lib/session';
import type { ObservabilityJob } from '@/lib/observability';
import {
    compareVariantOutcomes,
    detectCostAnomalies,
    diffLines,
    evalCopyText,
    evaluateBudgets,
    previewAssignment,
    putLatencyBudget,
    readEvalCases,
    readExperiments,
    removeEvalCase,
    stableVariantIndex,
    summarizeTools,
    traceSteps,
    upsertEvalCase,
    upsertExperiment,
    variantForJob,
    writeEvalCases,
    writeExperiments,
    type Experiment,
    type LatencyBudget,
    type Variant,
} from './analytics';

const stored = new Map<string, string>();

beforeEach(() => {
    stored.clear();
    Object.assign(globalThis, {
        window: {
            localStorage: {
                getItem: (key: string) => stored.get(key) ?? null,
                setItem: (key: string, value: string) => void stored.set(key, value),
                removeItem: (key: string) => void stored.delete(key),
            },
        },
    });
});

afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
});

const variant = (key: 'A' | 'B', label: string, model = ''): Variant => ({
    key,
    label,
    model,
    harness: 'default',
    promptLabel: label,
    promptVersion: '1',
    prompt: `prompt ${key}`,
    toolPreset: 'default',
});

const experiment = (variants: [Variant, Variant] = [variant('A', 'variant-a', 'model-a'), variant('B', 'variant-b', 'model-b')]): Experiment => ({
    id: 'exp-1',
    name: 'Harness test',
    salt: 'salt',
    variants,
    createdAt: '2026-01-01T00:00:00.000Z',
});

const job = (input: Partial<ObservabilityJob> & Pick<ObservabilityJob, 'id' | 'state'>): ObservabilityJob => ({
    repositoryFullName: 'acme/api',
    sourceRef: 'acme/api#1',
    createdAt: '2026-01-10T08:00:00.000Z',
    ...input,
});

const event = (seq: number, type: string, payload: Record<string, unknown> | null): JobEvent =>
    ({ id: `e${seq}`, seq, type, level: 'info', message: null, payload, createdAt: `2026-01-01T00:00:0${seq}Z` }) as unknown as JobEvent;

describe('evaluation cases', () => {
    it('creates, normalizes, stores and edits a case without losing its identity', () => {
        const list = upsertEvalCase([], { name: '  Retry loop ', task: 'Fix the retry', checks: [' retries once ', '', 'logs the cause'] }, '2026-01-01T00:00:00.000Z');
        expect(list[0]).toMatchObject({ name: 'Retry loop', task: 'Fix the retry', checks: ['retries once', 'logs the cause'], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });

        writeEvalCases(list);
        expect(readEvalCases()).toEqual(list);

        const edited = upsertEvalCase(list, { id: list[0].id, name: 'Retry loop', task: 'Fix the retry again', checks: [] }, '2026-02-01T00:00:00.000Z');
        expect(edited).toHaveLength(1);
        expect(edited[0].id).toBe(list[0].id);
        expect(edited[0].createdAt).toBe('2026-01-01T00:00:00.000Z');
        expect(edited[0].updatedAt).toBe('2026-02-01T00:00:00.000Z');
        expect(removeEvalCase(edited, list[0].id)).toEqual([]);
    });

    it('refuses a case without a name or task, and copies the checks with the prompt', () => {
        expect(upsertEvalCase([], { name: ' ', task: 'x', checks: [] })).toEqual([]);
        expect(upsertEvalCase([], { name: 'x', task: '', checks: [] })).toEqual([]);
        const copy = evalCopyText({ id: 'e', name: 'Case', task: 'Do it', checks: ['no crash'], createdAt: '', updatedAt: '' });
        expect(copy).toContain('Do it');
        expect(copy).toContain('- [ ] no crash');
    });
});

describe('experiments', () => {
    it('round-trips through local storage and keeps both variants', () => {
        const list = upsertExperiment([], { id: 'exp-1', name: 'A/B', salt: 's', variants: [variant('A', 'a'), variant('B', 'b')] });
        writeExperiments(list);
        const read = readExperiments();
        expect(read).toHaveLength(1);
        expect(read[0].variants.map((entry) => entry.label)).toEqual(['a', 'b']);
        expect(read[0].salt).toBe('s');
    });

    it('assigns deterministically by job id and uses both sides', () => {
        expect(stableVariantIndex('job-1', 'salt')).toBe(stableVariantIndex('job-1', 'salt'));
        expect([0, 1]).toContain(stableVariantIndex('job-1', 'salt'));
        const ids = Array.from({ length: 40 }, (_, index) => `job-${index}`);
        const split = previewAssignment(ids, 'salt');
        expect(split.a + split.b).toBe(ids.length);
        expect(split.a).toBeGreaterThan(0);
        expect(split.b).toBeGreaterThan(0);
    });

    it('marks a job by its label or model and leaves the rest unlabeled', () => {
        const exp = experiment();
        const byLabel = job({ id: '1', state: 'SUCCEEDED', issueTitle: 'Fix [variant-a] flake' });
        const byModel = job({ id: '2', state: 'FAILED', agentModel: 'model-b' });
        const unlabeled = job({ id: '3', state: 'SUCCEEDED' });
        expect(variantForJob(byLabel, exp)).toBe('A');
        expect(variantForJob(byModel, exp)).toBe('B');
        expect(variantForJob(unlabeled, exp)).toBeNull();

        const comparison = compareVariantOutcomes([byLabel, byModel, unlabeled], exp);
        expect(comparison.labeled).toBe(2);
        expect(comparison.unlabeled).toBe(1);
        expect(comparison.rows[0].score.successRate).toBe(1);
        expect(comparison.rows[1].score.failureRate).toBe(1);
    });
});

describe('diffLines', () => {
    it('keeps common lines and marks removals and additions', () => {
        expect(diffLines('a\nb', 'a\nc')).toEqual([
            { type: 'same', text: 'a' },
            { type: 'remove', text: 'b' },
            { type: 'add', text: 'c' },
        ]);
        expect(diffLines('same', 'same')).toEqual([{ type: 'same', text: 'same' }]);
        expect(diffLines('one', 'one\ntwo')).toEqual([
            { type: 'same', text: 'one' },
            { type: 'add', text: 'two' },
        ]);
    });

    it('caps very long prompts', () => {
        const before = Array.from({ length: 400 }, (_, index) => `line ${index}`).join('\n');
        const lines = diffLines(before, before, 10);
        expect(lines).toHaveLength(10);
    });
});

describe('summarizeTools and budgets', () => {
    it('counts calls, errors and durations per tool', () => {
        const rows = summarizeTools([
            { name: 'read_file', status: 'done', durationMs: 100 },
            { name: 'read_file', status: 'done', durationMs: 300, isError: true },
            { name: 'read_file', status: 'denied' },
            { name: 'write_file', status: 'running' },
        ]);
        expect(rows[0]).toMatchObject({ name: 'read_file', calls: 3, errors: 2, durations: 2, totalMs: 400, averageMs: 200, maxMs: 300 });
        expect(rows[1]).toMatchObject({ name: 'write_file', calls: 1, errors: 0, averageMs: null, maxMs: null });
    });

    it('flags only budgets whose durations exist and are exceeded', () => {
        const budgets: LatencyBudget[] = [
            { id: 'job', scope: 'job', name: '', maxMs: 1000 },
            { id: 'read', scope: 'tool', name: 'read_file', maxMs: 150 },
            { id: 'missing', scope: 'tool', name: 'unknown_tool', maxMs: 1 },
        ];
        const violations = evaluateBudgets(budgets, {
            jobDurationMs: 1500,
            tools: [{ name: 'read_file', calls: 2, errors: 0, durations: 2, totalMs: 400, averageMs: 200, maxMs: 250 }],
        });
        expect(violations.map((entry) => entry.budget.id)).toEqual(['job', 'read']);
        expect(violations[0]).toMatchObject({ actualMs: 1500, overMs: 500, sample: 'job total' });
        expect(violations[1]).toMatchObject({ actualMs: 200, overMs: 50 });
        expect(evaluateBudgets(budgets, { jobDurationMs: null, tools: [] })).toEqual([]);
    });

    it('de-duplicates budgets by scope and name', () => {
        const first = putLatencyBudget([], { scope: 'tool', name: 'read_file', maxMs: 1000 });
        const second = putLatencyBudget(first, { scope: 'tool', name: 'READ_FILE', maxMs: 2000 });
        expect(second).toHaveLength(1);
        expect(second[0]).toMatchObject({ id: first[0].id, maxMs: 2000 });
    });
});

describe('detectCostAnomalies', () => {
    it('compares each day with the previous reported days and flags a spike', () => {
        const days = [
            ...Array.from({ length: 7 }, (_, index) => ({ day: `2026-01-0${index + 1}`, costUsd: 10 })),
            { day: '2026-01-08', costUsd: 25 },
            { day: '2026-01-09', costUsd: 10 },
        ];
        const anomalies = detectCostAnomalies(days);
        expect(anomalies).toHaveLength(1);
        expect(anomalies[0]).toMatchObject({ day: '2026-01-08', costUsd: 25, baselineUsd: 10, ratio: 2.5, excessUsd: 15 });
    });

    it('handles a zero baseline and the minimum absolute spend', () => {
        const zero = [...Array.from({ length: 7 }, (_, index) => ({ day: `2026-01-0${index + 1}`, costUsd: 0 })), { day: '2026-01-08', costUsd: 5 }];
        expect(detectCostAnomalies(zero)[0]).toMatchObject({ day: '2026-01-08', baselineUsd: 0, ratio: null });
        expect(detectCostAnomalies([...zero.slice(0, 7), { day: '2026-01-08', costUsd: 0.5 }], { minUsd: 1 })).toEqual([]);
        expect(detectCostAnomalies([])).toEqual([]);
    });
});

describe('traceSteps', () => {
    it('orders by sequence and caps the payload detail', () => {
        const steps = traceSteps([event(2, 'agent.tool.completed', { output: 'x'.repeat(100) }), event(1, 'agent.tool.started', { toolName: 'read_file' })], 10);
        expect(steps.map((step) => step.seq)).toEqual([1, 2]);
        expect(steps[0].detail).toContain('toolName');
        expect(steps[1].detail.endsWith('…')).toBe(true);
        expect(traceSteps([], 10)).toEqual([]);
    });
});
