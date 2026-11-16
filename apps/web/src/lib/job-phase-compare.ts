/**
 * Run comparison by phase and tool: split a job's events into its phases, measure each phase without double counting,
 * and compare two runs so the slowest difference is the first thing a person sees. Pure and clock-free.
 */

import { phaseOf } from './job-view';
import type { JobEvent } from './session';

export type PhaseTime = {
    label: string;
    durationMs: number;
    toolCalls: number;
    toolErrors: number;
};

export type ToolUse = { name: string; calls: number; errors: number };

export type RunAnalysis = {
    phases: PhaseTime[];
    tools: ToolUse[];
    totalMs: number;
    toolCalls: number;
    toolErrors: number;
    firstAt: string | null;
    lastAt: string | null;
};

const UNNAMED_PHASE = 'Run';
const timeOf = (value: string | null | undefined): number | null => {
    if (!value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};
const toolName = (event: Pick<JobEvent, 'payload'>): string => {
    const value = event.payload?.toolName ?? event.payload?.name;
    return typeof value === 'string' && value.trim() ? value.trim() : 'tool';
};

const byTime = (left: JobEvent, right: JobEvent): number => left.seq - right.seq || left.createdAt.localeCompare(right.createdAt);

/** The phase labels in order, with the time each one started. */
function phaseMarkers(events: readonly JobEvent[]): Array<{ at: number; label: string }> {
    const markers: Array<{ at: number; label: string }> = [];
    for (const event of events) {
        if (event.level === 'error') continue;
        const at = timeOf(event.createdAt);
        const phase = phaseOf(event);
        if (at !== null && phase) markers.push({ at, label: phase.label });
    }
    return markers;
}

/**
 * One run split by phase. The first gap (before the first phase marker) counts as "Run"; the last marker runs until the
 * job ended. A phase seen twice (two advisor passes) is merged, so a comparison is per phase name, not per visit.
 */
export function analyzeRun(events: readonly JobEvent[], options: { endedAt?: string | null } = {}): RunAnalysis {
    const ordered = [...events].sort(byTime);
    const phases = new Map<string, PhaseTime>();
    const tools = new Map<string, ToolUse>();
    const firstAt = timeOf(ordered[0]?.createdAt);
    const lastEventAt = timeOf(ordered[ordered.length - 1]?.createdAt);
    const ended = timeOf(options.endedAt) ?? lastEventAt;

    const bump = (label: string, durationMs: number) => {
        const entry = phases.get(label) ?? { label, durationMs: 0, toolCalls: 0, toolErrors: 0 };
        entry.durationMs += Math.max(0, durationMs);
        phases.set(label, entry);
    };
    const bumpTool = (label: string, error = false) => {
        const entry = phases.get(label) ?? { label, durationMs: 0, toolCalls: 0, toolErrors: 0 };
        entry.toolCalls += 1;
        if (error) entry.toolErrors += 1;
        phases.set(label, entry);
    };
    const markers = phaseMarkers(ordered);
    let label = UNNAMED_PHASE;
    let current = firstAt;
    // Events before the first marker belong to the unnamed run phase.
    const start = firstAt ?? 0;
    if (markers.length) {
        if (firstAt !== null && markers[0]!.at > firstAt) bump(UNNAMED_PHASE, markers[0]!.at - firstAt);
        current = markers[0]!.at;
    }

    let markerIndex = 0;
    let phaseStart = current ?? start;
    const advance = (at: number) => {
        if (at > phaseStart) bump(label, at - phaseStart);
        const marker = markers[markerIndex];
        label = marker?.label ?? UNNAMED_PHASE;
        phaseStart = at;
    };

    for (const event of ordered) {
        const at = timeOf(event.createdAt);
        if (at === null) continue;
        while (markerIndex < markers.length && markers[markerIndex]!.at <= at) {
            const marker = markers[markerIndex]!;
            advance(marker.at);
            markerIndex += 1;
        }
        if (event.type === 'agent.tool.started') {
            bumpTool(label);
            const name = toolName(event);
            const entry = tools.get(name) ?? { name, calls: 0, errors: 0 };
            entry.calls += 1;
            tools.set(name, entry);
        } else if (event.type === 'agent.tool.completed' && event.payload?.isError === true) {
            bumpTool(label, true);
            const name = toolName(event);
            const entry = tools.get(name) ?? { name, calls: 0, errors: 0 };
            entry.errors += 1;
            tools.set(name, entry);
        }
    }
    if (ended !== null && ended > phaseStart) bump(label, ended - phaseStart);

    const phaseList = [...phases.values()].filter((entry) => entry.durationMs > 0 || entry.toolCalls > 0).sort((a, b) => b.durationMs - a.durationMs || a.label.localeCompare(b.label));
    const toolList = [...tools.values()].sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
    return {
        phases: phaseList,
        tools: toolList,
        totalMs: phaseList.reduce((sum, entry) => sum + entry.durationMs, 0),
        toolCalls: toolList.reduce((sum, entry) => sum + entry.calls, 0),
        toolErrors: toolList.reduce((sum, entry) => sum + entry.errors, 0),
        firstAt: ordered[0]?.createdAt ?? null,
        lastAt: options.endedAt ?? ordered[ordered.length - 1]?.createdAt ?? null,
    };
}

export type PhaseDelta = {
    label: string;
    leftMs: number | null;
    rightMs: number | null;
    /** Right minus left; positive means the right run spent longer. */
    deltaMs: number | null;
    leftCalls: number;
    rightCalls: number;
    slower: 'left' | 'right' | 'same';
};

export type ToolDelta = { name: string; left: number; right: number; delta: number; more: 'left' | 'right' | 'same' };

export type RunComparison = {
    phases: PhaseDelta[];
    tools: ToolDelta[];
    total: { left: number; right: number; deltaMs: number };
    toolCalls: { left: number; right: number; delta: number };
    /** Biggest changes first: the phases worth opening. */
    slowest: PhaseDelta[];
};

export function compareRuns(left: RunAnalysis, right: RunAnalysis): RunComparison {
    const leftPhases = new Map(left.phases.map((entry) => [entry.label, entry]));
    const rightPhases = new Map(right.phases.map((entry) => [entry.label, entry]));
    const labels = [...new Set([...leftPhases.keys(), ...rightPhases.keys()])];
    const phases: PhaseDelta[] = labels.map((label) => {
        const one = leftPhases.get(label);
        const two = rightPhases.get(label);
        const deltaMs = one && two ? two.durationMs - one.durationMs : null;
        return {
            label,
            leftMs: one?.durationMs ?? null,
            rightMs: two?.durationMs ?? null,
            deltaMs,
            leftCalls: one?.toolCalls ?? 0,
            rightCalls: two?.toolCalls ?? 0,
            slower: deltaMs === null || deltaMs === 0 ? 'same' : deltaMs > 0 ? 'right' : 'left',
        };
    });
    phases.sort((a, b) => Math.abs(b.deltaMs ?? 0) - Math.abs(a.deltaMs ?? 0) || (b.leftMs ?? 0) + (b.rightMs ?? 0) - ((a.leftMs ?? 0) + (a.rightMs ?? 0)));

    const leftTools = new Map(left.tools.map((entry) => [entry.name, entry]));
    const rightTools = new Map(right.tools.map((entry) => [entry.name, entry]));
    const tools: ToolDelta[] = [...new Set([...leftTools.keys(), ...rightTools.keys()])].map((name) => {
        const one = leftTools.get(name)?.calls ?? 0;
        const two = rightTools.get(name)?.calls ?? 0;
        return { name, left: one, right: two, delta: two - one, more: two === one ? 'same' : two > one ? 'right' : 'left' };
    });
    tools.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || b.left + b.right - (a.left + a.right) || a.name.localeCompare(b.name));

    return {
        phases,
        tools,
        total: { left: left.totalMs, right: right.totalMs, deltaMs: right.totalMs - left.totalMs },
        toolCalls: { left: left.toolCalls, right: right.toolCalls, delta: right.toolCalls - left.toolCalls },
        slowest: phases.filter((entry) => entry.deltaMs !== null && entry.deltaMs !== 0).slice(0, 5),
    };
}
