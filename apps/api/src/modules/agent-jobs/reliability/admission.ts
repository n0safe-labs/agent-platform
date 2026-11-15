/**
 * Admission control: rejects new work when the shared queue is deep or when one
 * project or user already holds too many slots. Every admitted request must be
 * released, so limit counters are explicit and local (no timers).
 */

export type AdmissionRejection = 'queue-full' | 'project-limit' | 'user-limit';

export interface AdmissionRequest {
    projectId: string;
    userId: string;
    /** Current shared queue depth, measured by the caller. */
    depth: number;
}

export interface AdmissionSnapshot {
    depth: number;
    maxDepth: number;
    activeProjects: number;
    activeUsers: number;
    admitted: number;
    rejected: number;
}

export type AdmissionDecision =
    | { admitted: true; retryAfterMs: 0; snapshot: AdmissionSnapshot }
    | { admitted: false; reason: AdmissionRejection; retryAfterMs: number; snapshot: AdmissionSnapshot };

export interface AdmissionOptions {
    maxDepth?: number;
    maxPerProject?: number;
    maxPerUser?: number;
    /** Suggested delay before the caller retries admission. */
    retryAfterMs?: number;
}

export class AdmissionController {
    private readonly maxDepth: number;
    private readonly maxPerProject: number;
    private readonly maxPerUser: number;
    private readonly retryAfterMs: number;
    private readonly perProject = new Map<string, number>();
    private readonly perUser = new Map<string, number>();
    private admitted = 0;
    private rejected = 0;

    constructor(options: AdmissionOptions = {}) {
        this.maxDepth = positive(options.maxDepth ?? 100, 'maxDepth');
        this.maxPerProject = positive(options.maxPerProject ?? 10, 'maxPerProject');
        this.maxPerUser = positive(options.maxPerUser ?? 5, 'maxPerUser');
        this.retryAfterMs = Math.max(0, options.retryAfterMs ?? 5_000);
    }

    admit(request: AdmissionRequest): AdmissionDecision {
        if (!request.projectId || !request.userId) throw new Error('projectId and userId are required');
        if (!Number.isFinite(request.depth) || request.depth < 0) throw new Error('depth must be a non-negative number');

        const snapshot = this.snapshot(request.depth);
        const reject = (reason: AdmissionRejection): AdmissionDecision => {
            this.rejected += 1;
            return { admitted: false, reason, retryAfterMs: this.retryAfterMs, snapshot: { ...snapshot, rejected: this.rejected } };
        };

        if (request.depth >= this.maxDepth) return reject('queue-full');
        if ((this.perProject.get(request.projectId) ?? 0) >= this.maxPerProject) return reject('project-limit');
        if ((this.perUser.get(request.userId) ?? 0) >= this.maxPerUser) return reject('user-limit');

        this.perProject.set(request.projectId, (this.perProject.get(request.projectId) ?? 0) + 1);
        this.perUser.set(request.userId, (this.perUser.get(request.userId) ?? 0) + 1);
        this.admitted += 1;
        return { admitted: true, retryAfterMs: 0, snapshot: this.snapshot(request.depth) };
    }

    release(projectId: string, userId: string): void {
        decrement(this.perProject, projectId);
        decrement(this.perUser, userId);
    }

    activeFor(projectId: string, userId: string): { project: number; user: number } {
        return {
            project: this.perProject.get(projectId) ?? 0,
            user: this.perUser.get(userId) ?? 0,
        };
    }

    snapshot(depth = 0): AdmissionSnapshot {
        return {
            depth,
            maxDepth: this.maxDepth,
            activeProjects: this.perProject.size,
            activeUsers: this.perUser.size,
            admitted: this.admitted,
            rejected: this.rejected,
        };
    }
}

function decrement(counter: Map<string, number>, key: string): void {
    const current = counter.get(key) ?? 0;
    if (current <= 1) counter.delete(key);
    else counter.set(key, current - 1);
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}
