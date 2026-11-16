import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService } from '../services/agent-jobs.service';
import { isAgentRole } from '../utils/roles';
import { budgetPool, budgetShortfall, childBudgetOf, perChildBudget, remainingBudget, reserveBudget } from './spawn-budget';

export const MAX_BEST_OF_N_CANDIDATES = 8;

export interface BestOfNMeta {
    groupId: string;
    index: number;
    total: number;
    label: string;
    seed: string;
}

export interface BestOfNCandidate {
    jobId: string;
    state: string;
    title: string | null;
    label: string;
    index: number;
    total: number;
    seed: string;
    startedAt: string | null;
    finishedAt: string | null;
    resultSummary: string | null;
    winner: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const groupIdOf = (parentJobId: string) => `bon:${parentJobId}`;

/** Candidate metadata persisted in the child's policy snapshot, so no table is needed. */
export function bestOfNMeta(job: { policySnapshot?: Record<string, unknown> | null }): BestOfNMeta | null {
    const raw = isRecord(job.policySnapshot) ? job.policySnapshot.bestOfN : null;
    if (!isRecord(raw)) return null;
    const { groupId, index, total, label, seed } = raw;
    if (typeof groupId !== 'string' || typeof index !== 'number' || typeof total !== 'number' || typeof label !== 'string' || typeof seed !== 'string') return null;
    return { groupId, index, total, label, seed };
}

const viewOf = (job: AgentJob, meta: BestOfNMeta, winner: string | null): BestOfNCandidate => ({
    jobId: job.id,
    state: job.state,
    title: job.issueTitle,
    label: meta.label,
    index: meta.index,
    total: meta.total,
    seed: meta.seed,
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    resultSummary: job.resultSummary,
    winner: job.id === winner,
});

/** Runs N sub-agent candidates for the same task, lists them and records the person's pick as a job event. */
@Injectable()
export class BestOfNJobsService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly configs: AgentRepositoryConfigsRepository,
        private readonly events: AgentJobEventsService,
        private readonly flags: AgentJobsRepository,
    ) {}

    async create(parentJobId: string, input: { count: number; prompt?: string | null; title?: string | null }): Promise<{ groupId: string; candidates: BestOfNCandidate[]; refused: Array<{ index: number; reason: string }> }> {
        if (!Number.isInteger(input.count) || input.count < 1 || input.count > MAX_BEST_OF_N_CANDIDATES) {
            throw new BadRequestException(`Best-of-N needs 1-${MAX_BEST_OF_N_CANDIDATES} candidates`);
        }
        const parent = await this.jobs.getJobOrThrow(parentJobId);
        if (parent.parentJobId) throw new BadRequestException('A sub-agent cannot start best-of-N candidates');
        const workScope = parent.sourceScope ?? parent.repositoryFullName;
        const config = await this.configs.findByScope(parent.sourcePlugin, workScope);
        const children = await this.jobs.listChildren(parent.id);
        const pool = budgetPool(parent.policySnapshot, config);
        const childBudget = perChildBudget(pool, config?.maxSubAgents ?? input.count);
        let remaining = remainingBudget(pool, children.map(childBudgetOf));
        const groupId = groupIdOf(parent.id);
        const baseTitle = (input.title ?? parent.issueTitle ?? `Best of N for ${workScope}#${parent.issueNumber}`).slice(0, 450);
        const basePrompt = input.prompt ?? parent.prompt ?? '';
        const role = isAgentRole(parent.role) ? parent.role : undefined;
        const candidates: BestOfNCandidate[] = [];
        const refused: Array<{ index: number; reason: string }> = [];

        await this.events.record(parent.id, 'job.best_of_n_started', {
            message: `Best-of-N: ${input.count} candidate${input.count === 1 ? '' : 's'} requested`,
            payload: { groupId, count: input.count },
        });

        for (let index = 0; index < input.count; index += 1) {
            const shortfall = budgetShortfall(remaining, childBudget);
            if (shortfall) {
                refused.push({ index, reason: `budget exceeded: ${shortfall}` });
                break;
            }
            const seed = createHash('sha256').update(`${parent.id}:${index}`).digest('hex').slice(0, 12);
            const label = `candidate-${index + 1}`;
            const spawned = await this.jobs.spawnSubAgent({
                parentJobId: parent.id,
                repositoryFullName: workScope,
                sourcePlugin: parent.sourcePlugin,
                issueNumber: parent.issueNumber,
                targetType: parent.targetType === 'pull_request' ? 'pull_request' : 'issue',
                role,
                title: `${baseTitle} [${label}/${input.count}]`,
                prompt: `${basePrompt}\n\nBest-of-N ${label}/${input.count}. Seed: ${seed}. Try an independent solution to the same task; do not coordinate with other candidates.`.trim(),
            });
            if (!spawned.spawned || !spawned.job) {
                refused.push({ index, reason: spawned.reason ?? 'sub-agent not spawned' });
                break;
            }

            const meta: BestOfNMeta = { groupId, index, total: input.count, label, seed };
            const policySnapshot = { ...(isRecord(spawned.job.policySnapshot) ? spawned.job.policySnapshot : {}), bestOfN: meta, spawnBudget: childBudget };
            const updated = (await this.flags.patch(spawned.job.id, { policySnapshot })) ?? { ...spawned.job, policySnapshot };
            remaining = reserveBudget(remaining, childBudget);
            candidates.push(viewOf(updated, meta, null));
            await this.events.record(parent.id, 'job.best_of_n_candidate', {
                message: `Candidate ${label}/${input.count} spawned as ${spawned.job.id}`,
                payload: { groupId, candidateJobId: spawned.job.id, index, label, seed, budget: childBudget },
            });
        }

        return { groupId, candidates, refused };
    }

    async list(parentJobId: string): Promise<{ groupId: string; candidates: BestOfNCandidate[]; winner: string | null }> {
        await this.jobs.getJobOrThrow(parentJobId);
        const groupId = groupIdOf(parentJobId);
        const children = (await this.jobs.listChildren(parentJobId)).filter((child) => bestOfNMeta(child)?.groupId === groupId);
        const picks = (await this.events.history(parentJobId, 0, 500, true)).filter((event) => event.type === 'job.best_of_n_picked' && event.payload?.groupId === groupId);
        const winner = typeof picks[picks.length - 1]?.payload?.candidateJobId === 'string' ? (picks[picks.length - 1].payload?.candidateJobId as string) : null;
        const candidates = children.map((child) => viewOf(child, bestOfNMeta(child)!, winner));
        return { groupId, candidates, winner: candidates.some((candidate) => candidate.jobId === winner) ? winner : null };
    }

    async pick(parentJobId: string, candidateJobId: string, actor: string): Promise<BestOfNCandidate> {
        await this.jobs.getJobOrThrow(parentJobId);
        const groupId = groupIdOf(parentJobId);
        const child = (await this.jobs.listChildren(parentJobId)).find((entry) => entry.id === candidateJobId && bestOfNMeta(entry)?.groupId === groupId);
        if (!child) throw new NotFoundException('Candidate does not belong to this job');
        await this.events.record(parentJobId, 'job.best_of_n_picked', {
            message: `Candidate ${candidateJobId} picked by ${actor}`,
            payload: { groupId, candidateJobId, actor },
        });
        return viewOf(child, bestOfNMeta(child)!, candidateJobId);
    }
}
