/**
 * Tool-call counts per job and role. Pure: the caller turns `agent.span` and tool events into samples; this module
 * builds the compact matrix (tools × roles) and the per-job rows the quality page shows.
 */

export interface ToolMatrixSample {
    jobId: string;
    role: string;
    tool: string;
    ok?: boolean;
}

export interface ToolRow {
    tool: string;
    total: number;
    errors: number;
    byRole: Record<string, number>;
}

export interface JobToolRow {
    jobId: string;
    role: string;
    total: number;
    errors: number;
    byTool: Record<string, number>;
}

export interface ToolMatrix {
    /** Column order for the role matrix, alphabetical. */
    roles: string[];
    tools: ToolRow[];
    jobs: JobToolRow[];
    totalCalls: number;
    totalErrors: number;
}

const nonEmpty = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${label} must be a non-empty string`);
    return value.trim();
};

export const buildToolMatrix = (samples: readonly ToolMatrixSample[]): ToolMatrix => {
    if (!Array.isArray(samples)) throw new TypeError('tool samples must be an array');
    const roles = new Set<string>();
    const tools = new Map<string, { total: number; errors: number; byRole: Map<string, number> }>();
    const jobs = new Map<string, { role: string; total: number; errors: number; byTool: Map<string, number> }>();

    for (const [index, sample] of samples.entries()) {
        if (!sample || typeof sample !== 'object') throw new TypeError(`tool sample at index ${index} must be an object`);
        const jobId = nonEmpty(sample.jobId, `tool sample at index ${index} jobId`);
        const role = nonEmpty(sample.role, `tool sample at index ${index} role`);
        const tool = nonEmpty(sample.tool, `tool sample at index ${index} tool`);
        if (sample.ok !== undefined && typeof sample.ok !== 'boolean') throw new TypeError(`tool sample at index ${index} ok must be a boolean`);

        roles.add(role);
        const toolEntry = tools.get(tool) ?? { total: 0, errors: 0, byRole: new Map<string, number>() };
        toolEntry.total += 1;
        toolEntry.byRole.set(role, (toolEntry.byRole.get(role) ?? 0) + 1);
        if (sample.ok === false) toolEntry.errors += 1;
        tools.set(tool, toolEntry);

        const jobEntry = jobs.get(jobId) ?? { role, total: 0, errors: 0, byTool: new Map<string, number>() };
        jobEntry.total += 1;
        jobEntry.byTool.set(tool, (jobEntry.byTool.get(tool) ?? 0) + 1);
        if (sample.ok === false) jobEntry.errors += 1;
        jobs.set(jobId, jobEntry);
    }

    const rows: ToolRow[] = [...tools.entries()]
        .map(([tool, entry]) => ({
            tool,
            total: entry.total,
            errors: entry.errors,
            byRole: Object.fromEntries([...entry.byRole.entries()].sort(([left], [right]) => left.localeCompare(right))),
        }))
        .sort((left, right) => right.total - left.total || left.tool.localeCompare(right.tool));

    const jobRows: JobToolRow[] = [...jobs.entries()]
        .map(([jobId, entry]) => ({
            jobId,
            role: entry.role,
            total: entry.total,
            errors: entry.errors,
            byTool: Object.fromEntries([...entry.byTool.entries()].sort(([left], [right]) => left.localeCompare(right))),
        }))
        .sort((left, right) => right.total - left.total || left.jobId.localeCompare(right.jobId));

    return {
        roles: [...roles].sort((left, right) => left.localeCompare(right)),
        tools: rows,
        jobs: jobRows,
        totalCalls: samples.length,
        totalErrors: samples.filter((sample) => sample.ok === false).length,
    };
};
