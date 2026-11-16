import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService } from '../services/agent-jobs.service';
import { buildDependencyGraph, validateDependency, type DependencyNode } from './dependency-graph';

export interface DependencyInput {
    /** Jobs that must succeed before this one starts. */
    blockedBy?: string[];
    /** Jobs this one must finish before they can start. */
    blocks?: string[];
}

const MAX_EDGES_PER_REQUEST = 20;
const GRAPH_LIMIT = 400;

interface StoredDependencies {
    blockedBy: string[];
    blocks: string[];
}

const strings = (value: unknown): string[] =>
    Array.isArray(value) ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== ''))] : [];

const targetOf = (job: AgentJob): Record<string, unknown> => (job.target && typeof job.target === 'object' && !Array.isArray(job.target) ? { ...(job.target as Record<string, unknown>) } : {});

/** Dependencies live in the target JSON, so an existing job needs no migration. */
export const dependenciesOf = (job: Pick<AgentJob, 'target'>): StoredDependencies => {
    const raw = targetOf(job as AgentJob).dependencies;
    if (!raw || typeof raw !== 'object') return { blockedBy: [], blocks: [] };
    const value = raw as Record<string, unknown>;
    return { blockedBy: strings(value.blockedBy), blocks: strings(value.blocks) };
};

const withDependencies = (job: AgentJob, next: StoredDependencies): Record<string, unknown> => {
    const target = targetOf(job);
    const clean = { blockedBy: [...new Set(next.blockedBy)], blocks: [...new Set(next.blocks)] };
    if (!clean.blockedBy.length && !clean.blocks.length) delete target.dependencies;
    else target.dependencies = clean;
    return target;
};

/** A pause this service set is released by this service; a person's pause is never undone by a dependency change. */
const dependencyHold = (job: AgentJob): boolean => targetOf(job).dependencyHold === true;

const withDependencyHold = (job: AgentJob, hold: boolean): Record<string, unknown> => {
    const target = targetOf(job);
    if (hold) target.dependencyHold = true;
    else delete target.dependencyHold;
    return target;
};

/**
 * Dependency edges are stored on both jobs (`blockedBy` here, `blocks` there) and checked against a live graph, so a
 * cycle can never be introduced. Queued jobs are paused while blocked and resumed when the last blocker succeeds.
 */
@Injectable()
export class JobDependenciesService {
    constructor(
        private readonly repository: AgentJobsRepository,
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
    ) {}

    private async nodes(): Promise<{ jobs: AgentJob[]; nodes: DependencyNode[] }> {
        const { jobs } = await this.repository.list({ limit: GRAPH_LIMIT });
        return { jobs, nodes: jobs.map((job) => ({ id: job.id, state: job.state, durationMs: this.durationOf(job), priority: job.priority, blockedBy: dependenciesOf(job).blockedBy })) };
    }

    private durationOf(job: AgentJob): number | null {
        if (!job.startedAt) return null;
        return (job.finishedAt?.getTime() ?? Date.now()) - job.startedAt.getTime();
    }

    async graph(jobId: string) {
        const job = await this.jobs.getJobOrThrow(jobId);
        const { nodes } = await this.nodes();
        if (!nodes.some((node) => node.id === job.id)) {
            nodes.push({ id: job.id, state: job.state, durationMs: this.durationOf(job), priority: job.priority, blockedBy: dependenciesOf(job).blockedBy });
        }
        const graph = buildDependencyGraph(nodes);
        return {
            jobId: job.id,
            focus: graph.nodes.find((node) => node.id === job.id) ?? null,
            graph,
        };
    }

    private async validate(blockedId: string, blockerId: string): Promise<void> {
        const { nodes } = await this.nodes();
        const result = validateDependency(nodes, blockedId, blockerId);
        if (!result.ok) throw new BadRequestException(result.reason ?? 'That dependency is not allowed');
    }

    private async link(blockerId: string, blockedId: string, actor: string): Promise<boolean> {
        if (blockerId === blockedId) throw new BadRequestException('A job cannot block itself');
        const [blocker, blocked] = await Promise.all([this.repository.findById(blockerId), this.repository.findById(blockedId)]);
        if (!blocker) throw new NotFoundException(`Unknown blocker job ${blockerId}`);
        if (!blocked) throw new NotFoundException(`Unknown blocked job ${blockedId}`);
        const blockerDeps = dependenciesOf(blocker);
        const blockedDeps = dependenciesOf(blocked);
        if (blockedDeps.blockedBy.includes(blockerId)) return false;
        await this.validate(blockedId, blockerId);

        await this.repository.patch(blockerId, { target: withDependencies(blocker, { ...blockerDeps, blocks: [...blockerDeps.blocks, blockedId] }) });
        await this.repository.patch(blockedId, { target: withDependencies(blocked, { ...blockedDeps, blockedBy: [...blockedDeps.blockedBy, blockerId] }) });
        await this.events.record(blockedId, 'job.dependency_added', {
            message: `Blocked by ${blockerId} (${blocker.state})`,
            payload: { actor, blockerId, blockedId, direction: 'blocked_by' },
        });
        await this.events.record(blockerId, 'job.dependency_added', {
            message: `Blocks ${blockedId}`,
            payload: { actor, blockerId, blockedId, direction: 'blocks' },
        });
        return true;
    }

    async add(jobId: string, input: DependencyInput, actor: string) {
        const job = await this.jobs.getJobOrThrow(jobId);
        const blockedBy = strings(input.blockedBy).slice(0, MAX_EDGES_PER_REQUEST);
        const blocks = strings(input.blocks).slice(0, MAX_EDGES_PER_REQUEST);
        if (!blockedBy.length && !blocks.length) throw new BadRequestException('Name at least one job to block or be blocked by');
        for (const blockerId of blockedBy) await this.link(blockerId, job.id, actor);
        for (const blockedId of blocks) await this.link(job.id, blockedId, actor);
        await this.reconcileJob(job.id, actor);
        for (const blockedId of blocks) await this.reconcileJob(blockedId, actor);
        return await this.graph(job.id);
    }

    async remove(blockerId: string, blockedId: string, actor: string) {
        const [blocker, blocked] = await Promise.all([this.repository.findById(blockerId), this.repository.findById(blockedId)]);
        if (!blocker || !blocked) throw new NotFoundException('That dependency does not exist');
        const blockerDeps = dependenciesOf(blocker);
        const blockedDeps = dependenciesOf(blocked);
        if (!blockedDeps.blockedBy.includes(blockerId)) throw new NotFoundException('That dependency does not exist');
        await this.repository.patch(blockerId, { target: withDependencies(blocker, { ...blockerDeps, blocks: blockerDeps.blocks.filter((id) => id !== blockedId) }) });
        await this.repository.patch(blockedId, { target: withDependencies(blocked, { ...blockedDeps, blockedBy: blockedDeps.blockedBy.filter((id) => id !== blockerId) }) });
        await this.events.record(blockedId, 'job.dependency_removed', {
            message: `No longer blocked by ${blockerId}`,
            payload: { actor, blockerId, blockedId },
        });
        await this.reconcileJob(blockedId, actor);
        return await this.graph(blockedId);
    }

    /** A queued blocked job is paused; once every blocker succeeded it is claimable again. */
    async reconcileJob(jobId: string, actor: string): Promise<'unblocked' | 'blocked' | 'unchanged'> {
        const job = await this.repository.findById(jobId);
        if (!job) return 'unchanged';
        const { blockedBy } = dependenciesOf(job);
        if (!blockedBy.length) {
            if (job.state === 'QUEUED' && job.paused && dependencyHold(job)) {
                await this.repository.patch(jobId, { paused: false, pausedAt: null, target: withDependencyHold(job, false) });
                await this.events.record(jobId, 'job.dependency_unblocked', { message: 'No blockers remain; the queued job is claimable', payload: { actor } });
                return 'unblocked';
            }
            return 'unchanged';
        }
        const states = await Promise.all(blockedBy.map(async (id) => (await this.repository.findById(id))?.state ?? null));
        const ready = states.every((state) => state === 'SUCCEEDED');
        if (job.state !== 'QUEUED') return 'unchanged';
        if (ready && job.paused && dependencyHold(job)) {
            await this.repository.patch(jobId, { paused: false, pausedAt: null, target: withDependencyHold(job, false) });
            await this.events.record(jobId, 'job.dependency_unblocked', {
                message: 'Every blocker succeeded; the queued job is claimable',
                payload: { actor, blockedBy },
            });
            return 'unblocked';
        }
        if (!ready && !job.paused) {
            await this.repository.patch(jobId, { paused: true, pausedAt: new Date(), target: withDependencyHold(job, true) });
            await this.events.record(jobId, 'job.blocked', {
                level: 'warn',
                message: `Waiting for ${blockedBy.length} blocker${blockedBy.length === 1 ? '' : 's'} before it can start`,
                payload: { actor, blockedBy, states: Object.fromEntries(blockedBy.map((id, index) => [id, states[index]])) },
            });
            return 'blocked';
        }
        return 'unchanged';
    }

    /** Called when a job finishes: every job waiting on it is rechecked, and the last success starts it. */
    async reconcileDependents(blockerId: string, actor = 'scheduler'): Promise<string[]> {
        const { jobs } = await this.repository.list({ limit: GRAPH_LIMIT });
        const dependents = jobs.filter((job) => dependenciesOf(job).blockedBy.includes(blockerId));
        const unblocked: string[] = [];
        for (const job of dependents) if ((await this.reconcileJob(job.id, actor)) === 'unblocked') unblocked.push(job.id);
        return unblocked;
    }
}
