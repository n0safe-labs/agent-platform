import { BadRequestException, Injectable } from '@nestjs/common';
import { AgentCheckpointsRepository } from '../repositories/agent-checkpoints.repository';
import type { AgentJobCheckpoint } from '@/config/drizzle/schema';

/**
 * Checkpoint metadata for a run. The data model and these helpers exist; the worker does not call them yet, so a
 * checkpoint never implies the filesystem can be restored. Replay starts from the task instead.
 */
@Injectable()
export class AgentCheckpointsService {
    constructor(private readonly checkpoints: AgentCheckpointsRepository) {}

    async record(jobId: string, step: number, state: Record<string, unknown> = {}): Promise<AgentJobCheckpoint> {
        if (!Number.isInteger(step) || step < 0) throw new BadRequestException('A checkpoint step must be a non-negative integer');
        return await this.checkpoints.create({ jobId, step, state });
    }

    async list(jobId: string): Promise<AgentJobCheckpoint[]> {
        return await this.checkpoints.listForJob(jobId);
    }
}
