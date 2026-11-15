/**
 * Admission and backpressure (pure).
 *
 * Checks the queue cap first, then each concurrency boundary in a fixed order so the same request always gets the same
 * refusal. `retryAfterMs` is advice for the caller; no timer or scheduler state lives here.
 */

export type QuotaDimension = 'project' | 'user' | 'model' | 'tool';

export interface QuotaLimits {
    projectConcurrency: number;
    userConcurrency: number;
    modelConcurrency: number;
    toolConcurrency: number;
    maxQueue: number;
    /** Advisory default when a limit is hit. Defaults to 1000ms. */
    retryAfterMs?: number;
}

export interface QuotaRequest {
    project: string;
    user: string;
    model: string;
    tool: string;
}

export interface QuotaUsage {
    active: Record<QuotaDimension, number>;
    queued: number;
}

export type AdmissionDecision =
    | { admit: true; detail: string }
    | {
          admit: false;
          reason: 'queue-full' | 'concurrency';
          dimension: QuotaDimension | 'queue';
          scope: string;
          retryAfterMs: number;
          detail: string;
      };

const count = (value: number, label: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
        throw new RangeError(`${label} must be a non-negative integer`);
    }
    return value;
};

const name = (value: string, label: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${label} must be a non-empty string`);
    return value;
};

export function decideAdmission(limits: QuotaLimits, request: QuotaRequest, usage: QuotaUsage): AdmissionDecision {
    if (!limits || typeof limits !== 'object') throw new TypeError('quota limits must be an object');
    const projectLimit = count(limits.projectConcurrency, 'project concurrency');
    const userLimit = count(limits.userConcurrency, 'user concurrency');
    const modelLimit = count(limits.modelConcurrency, 'model concurrency');
    const toolLimit = count(limits.toolConcurrency, 'tool concurrency');
    const maxQueue = count(limits.maxQueue, 'max queue');
    const retryAfterMs = count(limits.retryAfterMs ?? 1000, 'retryAfterMs');

    const project = name(request?.project, 'project');
    const user = name(request.user, 'user');
    const model = name(request.model, 'model');
    const tool = name(request.tool, 'tool');

    if (!usage || typeof usage !== 'object' || !usage.active) throw new TypeError('quota usage must be an object');
    const active: Record<QuotaDimension, number> = {
        project: count(usage.active.project, 'active project jobs'),
        user: count(usage.active.user, 'active user jobs'),
        model: count(usage.active.model, 'active model jobs'),
        tool: count(usage.active.tool, 'active tool jobs'),
    };
    const queued = count(usage.queued, 'queued jobs');

    if (queued >= maxQueue) {
        return {
            admit: false,
            reason: 'queue-full',
            dimension: 'queue',
            scope: 'queue',
            retryAfterMs,
            detail: `Queue is full: ${queued} queued at the limit of ${maxQueue}`,
        };
    }

    const checks: Array<{ dimension: QuotaDimension; scope: string; limit: number; used: number }> = [
        { dimension: 'project', scope: project, limit: projectLimit, used: active.project },
        { dimension: 'user', scope: user, limit: userLimit, used: active.user },
        { dimension: 'model', scope: model, limit: modelLimit, used: active.model },
        { dimension: 'tool', scope: tool, limit: toolLimit, used: active.tool },
    ];
    for (const check of checks) {
        if (check.used < check.limit) continue;
        return {
            admit: false,
            reason: 'concurrency',
            dimension: check.dimension,
            scope: check.scope,
            retryAfterMs,
            detail: `${check.dimension} "${check.scope}" is at its concurrency limit (${check.used}/${check.limit})`,
        };
    }

    return { admit: true, detail: 'Admitted' };
}
