import { describe, expect, it } from 'vitest';
import { AdmissionController } from './admission';

function setup(options: { maxDepth?: number; maxPerProject?: number; maxPerUser?: number } = {}) {
    return new AdmissionController({
        maxDepth: 10,
        maxPerProject: 3,
        maxPerUser: 2,
        retryAfterMs: 750,
        ...options,
    });
}

describe('AdmissionController', () => {
    it('admits work under every limit and counts active scopes', () => {
        const admission = setup();
        const decision = admission.admit({ projectId: 'p1', userId: 'u1', depth: 4 });
        expect(decision).toMatchObject({ admitted: true, retryAfterMs: 0 });
        expect(decision.snapshot).toMatchObject({
            depth: 4,
            activeProjects: 1,
            activeUsers: 1,
            admitted: 1,
            rejected: 0,
        });
        expect(admission.activeFor('p1', 'u1')).toEqual({ project: 1, user: 1 });
    });

    it('rejects at the queue depth boundary with a retry-after', () => {
        const admission = setup({ maxDepth: 5 });
        expect(admission.admit({ projectId: 'p', userId: 'u', depth: 4 }).admitted).toBe(true);
        const rejected = admission.admit({ projectId: 'p', userId: 'u', depth: 5 });
        expect(rejected).toMatchObject({ admitted: false, reason: 'queue-full', retryAfterMs: 750 });
        expect(rejected.snapshot.admitted).toBe(1);
        expect(rejected.snapshot.rejected).toBe(1);
    });

    it('enforces the per-project limit and frees a slot on release', () => {
        const admission = setup({ maxPerProject: 2 });
        expect(admission.admit({ projectId: 'p', userId: 'u1', depth: 0 }).admitted).toBe(true);
        expect(admission.admit({ projectId: 'p', userId: 'u2', depth: 0 }).admitted).toBe(true);
        expect(admission.admit({ projectId: 'p', userId: 'u3', depth: 0 })).toMatchObject({
            admitted: false,
            reason: 'project-limit',
        });

        admission.release('p', 'u1');
        expect(admission.activeFor('p', 'u1')).toEqual({ project: 1, user: 0 });
        expect(admission.admit({ projectId: 'p', userId: 'u3', depth: 0 }).admitted).toBe(true);
    });

    it('enforces the per-user limit across projects', () => {
        const admission = setup({ maxPerProject: 10, maxPerUser: 2 });
        expect(admission.admit({ projectId: 'p1', userId: 'u', depth: 0 }).admitted).toBe(true);
        expect(admission.admit({ projectId: 'p2', userId: 'u', depth: 0 }).admitted).toBe(true);
        expect(admission.admit({ projectId: 'p3', userId: 'u', depth: 0 })).toMatchObject({
            admitted: false,
            reason: 'user-limit',
        });

        admission.release('p2', 'u');
        expect(admission.admit({ projectId: 'p3', userId: 'u', depth: 0 }).admitted).toBe(true);
    });

    it('drops scope counters when the last slot is released', () => {
        const admission = setup();
        admission.admit({ projectId: 'p', userId: 'u', depth: 0 });
        admission.release('p', 'u');
        expect(admission.activeFor('p', 'u')).toEqual({ project: 0, user: 0 });
        expect(admission.snapshot().activeProjects).toBe(0);
        admission.release('p', 'u');
        expect(admission.activeFor('p', 'u')).toEqual({ project: 0, user: 0 });
    });

    it('validates requests and options', () => {
        const admission = setup();
        expect(() => admission.admit({ projectId: '', userId: 'u', depth: 0 })).toThrow(/projectId/);
        expect(() => admission.admit({ projectId: 'p', userId: '', depth: 0 })).toThrow(/projectId/);
        expect(() => admission.admit({ projectId: 'p', userId: 'u', depth: -1 })).toThrow(/depth/);
        expect(() => setup({ maxDepth: 0 })).toThrow(/maxDepth/);
        expect(() => setup({ maxPerProject: 0 })).toThrow(/maxPerProject/);
        expect(() => setup({ maxPerUser: 0 })).toThrow(/maxPerUser/);
    });
});
