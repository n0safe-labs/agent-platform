import { describe, expect, it } from 'vitest';
import { decideAdmission, type QuotaLimits, type QuotaRequest, type QuotaUsage } from './quotas';

const limits: QuotaLimits = {
    projectConcurrency: 2,
    userConcurrency: 2,
    modelConcurrency: 3,
    toolConcurrency: 4,
    maxQueue: 5,
    retryAfterMs: 2_500,
};

const request: QuotaRequest = { project: 'acme', user: 'ada', model: 'gpt', tool: 'shell' };

const usage = (overrides: Partial<QuotaUsage['active']> = {}, queued = 0): QuotaUsage => ({
    active: { project: 0, user: 0, model: 0, tool: 0, ...overrides },
    queued,
});

describe('decideAdmission', () => {
    it('admits below every limit', () => {
        expect(decideAdmission(limits, request, usage())).toEqual({ admit: true, detail: 'Admitted' });
    });

    it('refuses a full queue before looking at concurrency', () => {
        const decision = decideAdmission(limits, request, usage({ project: 99 }, 5));
        expect(decision).toMatchObject({
            admit: false,
            reason: 'queue-full',
            dimension: 'queue',
            scope: 'queue',
            retryAfterMs: 2_500,
        });
    });

    it('refuses each concurrency dimension with its scope and retry-after', () => {
        for (const dimension of ['project', 'user', 'model', 'tool'] as const) {
            const decision = decideAdmission(limits, request, usage({ [dimension]: limits[`${dimension}Concurrency`] }));
            expect(decision).toMatchObject({
                admit: false,
                reason: 'concurrency',
                dimension,
                scope: request[dimension],
                retryAfterMs: 2_500,
            });
        }
    });

    it('uses the first full boundary deterministically', () => {
        const decision = decideAdmission(limits, request, usage({ project: 2, user: 2 }));
        expect(decision).toMatchObject({ admit: false, dimension: 'project' });
    });

    it('rejects invalid limits and counts', () => {
        expect(() => decideAdmission({ ...limits, maxQueue: -1 }, request, usage())).toThrow(RangeError);
        expect(() => decideAdmission(limits, { ...request, project: '' }, usage())).toThrow(TypeError);
        expect(() => decideAdmission(limits, request, usage({ model: 1.5 }))).toThrow(RangeError);
    });
});
