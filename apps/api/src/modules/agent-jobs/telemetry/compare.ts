/**
 * Pure comparison of two run summaries. Deltas are signed (b - a) and percent changes are percentages of `a`.
 */

import { diffVersionTags, type VersionDiff, type VersionTags } from './versions';

export interface RunSummary {
    runId?: string;
    cost: number;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
    toolCalls?: Readonly<Record<string, number>>;
    failures?: readonly string[];
    files?: readonly string[];
    versions?: VersionTags;
}

export type RegressionKey = 'cost' | 'tokens' | 'duration' | 'failures';

export interface NumericDiff {
    a: number;
    b: number;
    delta: number;
    /** Percentage of `a`; null when `a` is zero and `b` is not. */
    percentChange: number | null;
    direction: 'up' | 'down' | 'same';
}

export interface ToolMixChange {
    tool: string;
    a: number;
    b: number;
    delta: number;
}

export interface ToolMixDiff {
    a: Record<string, number>;
    b: Record<string, number>;
    added: string[];
    removed: string[];
    changed: ToolMixChange[];
}

export interface FailureDiff {
    a: number;
    b: number;
    delta: number;
    added: string[];
    resolved: string[];
    persisting: string[];
}

export interface FileDiff {
    a: number;
    b: number;
    added: string[];
    removed: string[];
    common: string[];
}

export interface RunComparison {
    runA?: string;
    runB?: string;
    cost: NumericDiff;
    tokens: { input: NumericDiff; output: NumericDiff; total: NumericDiff };
    duration: NumericDiff;
    toolMix: ToolMixDiff;
    failures: FailureDiff;
    files: FileDiff;
    versions: VersionDiff;
    regressions: RegressionKey[];
}

const finite = (value: unknown, label: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
    if (value < 0) throw new RangeError(`${label} must be non-negative`);
    return value;
};

const label = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
    return value.trim();
};

const numericDiff = (a: number, b: number): NumericDiff => {
    const delta = b - a;
    return {
        a,
        b,
        delta,
        percentChange: a === 0 ? (b === 0 ? 0 : null) : (delta / a) * 100,
        direction: delta === 0 ? 'same' : delta > 0 ? 'up' : 'down',
    };
};

const countToolCalls = (calls: Readonly<Record<string, number>> | undefined): Record<string, number> => {
    const result: Record<string, number> = {};
    if (!calls) return result;
    for (const [tool, count] of Object.entries(calls)) {
        const name = label(tool, 'tool name');
        const value = finite(count, `tool "${name}" count`);
        if (value !== 0) result[name] = value;
    }
    return result;
};

const countItems = (items: readonly string[] | undefined, name: string): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const item of items ?? []) {
        const value = label(item, name);
        counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return counts;
};

const toolMixDiff = (a: Record<string, number>, b: Record<string, number>): ToolMixDiff => {
    const tools = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    const added: string[] = [];
    const removed: string[] = [];
    const changed: ToolMixChange[] = [];
    for (const tool of tools) {
        const before = a[tool] ?? 0;
        const after = b[tool] ?? 0;
        if (before === 0 && after > 0) added.push(tool);
        else if (before > 0 && after === 0) removed.push(tool);
        else if (before > 0 && after > 0 && before !== after) changed.push({ tool, a: before, b: after, delta: after - before });
    }
    return { a: { ...a }, b: { ...b }, added, removed, changed };
};

const failureDiff = (a: Map<string, number>, b: Map<string, number>): FailureDiff => {
    const labels = [...new Set([...a.keys(), ...b.keys()])].sort();
    const added: string[] = [];
    const resolved: string[] = [];
    const persisting: string[] = [];
    let totalA = 0;
    let totalB = 0;
    for (const value of a.values()) totalA += value;
    for (const value of b.values()) totalB += value;
    for (const value of labels) {
        const before = a.get(value) ?? 0;
        const after = b.get(value) ?? 0;
        if (after > before) added.push(value);
        if (before > after) resolved.push(value);
        if (Math.min(before, after) > 0) persisting.push(value);
    }
    return { a: totalA, b: totalB, delta: totalB - totalA, added, resolved, persisting };
};

const fileDiff = (a: readonly string[] | undefined, b: readonly string[] | undefined): FileDiff => {
    const left = new Set((a ?? []).map((file) => label(file, 'file')));
    const right = new Set((b ?? []).map((file) => label(file, 'file')));
    return {
        a: left.size,
        b: right.size,
        added: [...right].filter((file) => !left.has(file)).sort(),
        removed: [...left].filter((file) => !right.has(file)).sort(),
        common: [...left].filter((file) => right.has(file)).sort(),
    };
};

const validate = (run: RunSummary, name: string): void => {
    if (!run || typeof run !== 'object') throw new TypeError(`${name} must be an object`);
    finite(run.cost, `${name}.cost`);
    finite(run.inputTokens, `${name}.inputTokens`);
    finite(run.outputTokens, `${name}.outputTokens`);
    finite(run.durationMs, `${name}.durationMs`);
    if (run.runId !== undefined) label(run.runId, `${name}.runId`);
};

export const compareRunSummaries = (a: RunSummary, b: RunSummary): RunComparison => {
    validate(a, 'runA');
    validate(b, 'runB');

    const toolsA = countToolCalls(a.toolCalls);
    const toolsB = countToolCalls(b.toolCalls);
    const failuresA = countItems(a.failures, 'failure');
    const failuresB = countItems(b.failures, 'failure');

    const cost = numericDiff(a.cost, b.cost);
    const input = numericDiff(a.inputTokens, b.inputTokens);
    const output = numericDiff(a.outputTokens, b.outputTokens);
    const total = numericDiff(a.inputTokens + a.outputTokens, b.inputTokens + b.outputTokens);
    const duration = numericDiff(a.durationMs, b.durationMs);
    const failures = failureDiff(failuresA, failuresB);

    const regressions: RegressionKey[] = [];
    if (b.cost > a.cost) regressions.push('cost');
    if (b.inputTokens + b.outputTokens > a.inputTokens + a.outputTokens) regressions.push('tokens');
    if (b.durationMs > a.durationMs) regressions.push('duration');
    if (failures.delta > 0) regressions.push('failures');

    return {
        ...(a.runId === undefined ? {} : { runA: a.runId }),
        ...(b.runId === undefined ? {} : { runB: b.runId }),
        cost,
        tokens: { input, output, total },
        duration,
        toolMix: toolMixDiff(toolsA, toolsB),
        failures,
        files: fileDiff(a.files, b.files),
        versions: diffVersionTags(a.versions, b.versions),
        regressions,
    };
};
