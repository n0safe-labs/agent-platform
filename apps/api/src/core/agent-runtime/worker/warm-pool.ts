import { instanceId } from './docker-client';

/**
 * Warm pool: pre-created (never started) native workers, so a job does not pay for container creation at the moment it
 * starts. `AGENT_WARM_POOL` is the pool size (0 disables it, 8 is the ceiling). Workers are labelled and carry the instance
 * id, so several controllers on one engine never see each other's pool.
 *
 * LIMITATION, enforced: Docker fixes a container's environment at create time, and every worker gets its own AHP token,
 * prompt and tool switches. A pooled container therefore cannot serve another job as-is: a lease recycles the pre-created
 * container (its image is verified and resident) and the job container is created from the same image. A worker that ran a
 * job is never put back in the pool, so nothing a tool wrote to its workspace can reach another job.
 */

export const WARM_POOL_LABEL = 'agent-platform.pool';
export const WARM_LABEL = 'warm';
export const MAX_WARM_POOL = 8;

export interface WarmWorkerEntry {
    id: string;
    image: string;
    createdAt: number;
}

export interface WarmPoolWorker {
    id: string;
    state: 'idle';
    idleSince: number;
}

export function warmPoolSize(env: Record<string, string | undefined> = process.env): number {
    const raw = (env.AGENT_WARM_POOL ?? '').trim();
    if (!/^\d+$/.test(raw)) return 0;
    return Math.min(MAX_WARM_POOL, Number.parseInt(raw, 10));
}

export function warmPoolImage(env: Record<string, string | undefined> = process.env): string {
    return (env.AGENT_WORKER_IMAGE_NATIVE ?? '').trim() || 'agent-platform-worker:native';
}

/** Take the first pre-created worker for this image; the pool only ever holds workers that never ran a job. */
export function leaseWarmWorker(
    entries: readonly WarmWorkerEntry[],
    image: string,
): { entry: WarmWorkerEntry | null; rest: WarmWorkerEntry[] } {
    const index = entries.findIndex((entry) => entry.image === image);
    if (index < 0) return { entry: null, rest: [...entries] };
    return { entry: entries[index], rest: entries.filter((_, i) => i !== index) };
}

export interface WarmPoolHooks {
    /** Create (but do not start) a warm container; only the id is used. */
    createWarmWorker: (image: string, name: string) => Promise<{ id: string }>;
    removeWorker: (id: string) => Promise<void>;
    /** Test seam: the environment the pool reads its size/image from. */
    env?: () => Record<string, string | undefined>;
}

export class WarmPool {
    private entries: WarmWorkerEntry[] = [];
    private filling: Promise<void> | null = null;
    private counter = 0;

    constructor(private readonly hooks: WarmPoolHooks) {}

    private get environment(): Record<string, string | undefined> {
        return (this.hooks.env ?? (() => process.env))();
    }

    size(): number {
        return warmPoolSize(this.environment);
    }

    image(): string {
        return warmPoolImage(this.environment);
    }

    list(): WarmPoolWorker[] {
        return this.entries.map((entry) => ({ id: entry.id, state: 'idle', idleSince: entry.createdAt }));
    }

    /** Top the pool back up to its size. Never throws: a pool that cannot fill must not fail a job. */
    async ensure(): Promise<void> {
        if (this.size() === 0) return;
        if (this.filling) return await this.filling;
        this.filling = this.fill().finally(() => {
            this.filling = null;
        });
        return await this.filling;
    }

    private async fill(): Promise<void> {
        const size = this.size();
        const image = this.image();
        while (this.entries.length < size) {
            try {
                const created = await this.hooks.createWarmWorker(image, `agent-platform-warm-${instanceId()}-${++this.counter}`);
                this.entries.push({ id: created.id, image, createdAt: Date.now() });
            } catch {
                return;
            }
        }
    }

    /** Lease one pre-created worker, or null when none matches. The entry never comes back to the pool. */
    async lease(image: string): Promise<WarmWorkerEntry | null> {
        const { entry, rest } = leaseWarmWorker(this.entries, image);
        if (!entry) return null;
        this.entries = rest;
        await this.hooks.removeWorker(entry.id).catch(() => undefined);
        return entry;
    }

    /** Apply a scheduler plan (the runtime-adapter warm-pool planner): recycle what it asks for, create the rest. */
    async applyPlan(plan: { start: number; stop: readonly string[] }): Promise<void> {
        for (const id of plan.stop) {
            this.entries = this.entries.filter((entry) => entry.id !== id);
            await this.hooks.removeWorker(id).catch(() => undefined);
        }
        const image = this.image();
        for (let index = 0; index < Math.max(0, plan.start); index += 1) {
            try {
                const created = await this.hooks.createWarmWorker(image, `agent-platform-warm-${instanceId()}-${++this.counter}`);
                this.entries.push({ id: created.id, image, createdAt: Date.now() });
            } catch {
                return;
            }
        }
    }
}
