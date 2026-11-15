/**
 * Claim order across projects.
 *
 * Priority is strict: every job of a higher-priority project is claimed before any job of a lower-priority one. Inside a
 * priority tier, projects share turns by weight using smooth weighted round-robin, so a busy heavy project cannot starve a
 * light one. Everything is sorted into a canonical order, making the result independent of input order.
 */

export interface QueuedJob {
    id: string;
    /** Higher first. Defaults to 0. */
    priority?: number;
    /** Older first. Defaults to 0. */
    createdAt?: number;
}

export interface ProjectQueue {
    project: string;
    /** Higher tiers are served first. Defaults to 0. */
    priority?: number;
    /** Relative share of claims inside one tier. Must be positive. Defaults to 1. */
    weight?: number;
    jobs: readonly QueuedJob[];
}

export interface Claim {
    /** 0-based position in the claim order. */
    order: number;
    project: string;
    jobId: string;
    projectPriority: number;
    jobPriority: number;
}

interface NormalizedProject {
    project: string;
    priority: number;
    weight: number;
    jobs: { id: string; priority: number; createdAt: number }[];
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const normalize = (queues: readonly ProjectQueue[]): NormalizedProject[] => {
    if (!Array.isArray(queues)) throw new TypeError('project queues must be an array');
    const projects = new Set<string>();
    const jobIds = new Set<string>();

    return queues.map((queue) => {
        if (typeof queue !== 'object' || queue === null || typeof queue.project !== 'string' || queue.project.trim() === '') {
            throw new TypeError('each project queue needs a non-empty project name');
        }
        if (projects.has(queue.project)) throw new RangeError(`duplicate project "${queue.project}"`);
        projects.add(queue.project);

        const priority = queue.priority ?? 0;
        if (typeof priority !== 'number' || !Number.isFinite(priority)) {
            throw new RangeError(`project "${queue.project}" priority must be a finite number`);
        }
        const weight = queue.weight ?? 1;
        if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
            throw new RangeError(`project "${queue.project}" weight must be a finite, positive number`);
        }
        if (!Array.isArray(queue.jobs)) throw new TypeError(`project "${queue.project}" jobs must be an array`);
        const jobList: readonly QueuedJob[] = queue.jobs;

        const jobs = jobList.map((job) => {
            if (typeof job !== 'object' || job === null || typeof job.id !== 'string' || job.id.trim() === '') {
                throw new TypeError(`project "${queue.project}" has a job without an id`);
            }
            if (jobIds.has(job.id)) throw new RangeError(`duplicate job id "${job.id}"`);
            jobIds.add(job.id);
            const jobPriority = job.priority ?? 0;
            if (typeof jobPriority !== 'number' || !Number.isFinite(jobPriority)) {
                throw new RangeError(`job "${job.id}" priority must be a finite number`);
            }
            const createdAt = job.createdAt ?? 0;
            if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
                throw new RangeError(`job "${job.id}" createdAt must be a finite number`);
            }
            return { id: job.id, priority: jobPriority, createdAt };
        });

        jobs.sort(
            (a, b) =>
                b.priority - a.priority ||
                a.createdAt - b.createdAt ||
                byText(a.id, b.id),
        );
        return { project: queue.project, priority, weight, jobs };
    });
};

export function computeClaimOrder(queues: readonly ProjectQueue[]): Claim[] {
    const normalized = normalize(queues).filter((queue) => queue.jobs.length > 0);
    const tiers = new Map<number, NormalizedProject[]>();
    for (const queue of normalized) {
        const tier = tiers.get(queue.priority) ?? [];
        tier.push(queue);
        tiers.set(queue.priority, tier);
    }

    const claims: Claim[] = [];
    const priorities = [...tiers.keys()].sort((a, b) => b - a);
    for (const priority of priorities) {
        const tier = (tiers.get(priority) ?? []).sort((a, b) => byText(a.project, b.project));
        const current = new Map(tier.map((queue) => [queue.project, 0]));
        let active = tier.slice();

        while (active.length > 0) {
            const totalWeight = active.reduce((sum, queue) => sum + queue.weight, 0);
            for (const queue of active) current.set(queue.project, (current.get(queue.project) ?? 0) + queue.weight);

            let chosen = active[0];
            for (let index = 1; index < active.length; index += 1) {
                if ((current.get(active[index].project) ?? 0) > (current.get(chosen.project) ?? 0)) chosen = active[index];
            }

            const job = chosen.jobs.shift();
            if (!job) break;
            claims.push({
                order: claims.length,
                project: chosen.project,
                jobId: job.id,
                projectPriority: priority,
                jobPriority: job.priority,
            });
            current.set(chosen.project, (current.get(chosen.project) ?? 0) - totalWeight);
            if (chosen.jobs.length === 0) active = active.filter((queue) => queue !== chosen);
        }
    }

    return claims;
}
