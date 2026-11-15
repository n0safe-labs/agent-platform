import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentJobCheckpoints, type AgentJobCheckpoint, type NewAgentJobCheckpoint } from '@/config/drizzle/schema';

/** Checkpoint metadata for a job. The worker does not write these yet (see services/agent-checkpoints.service.ts). */
@Injectable()
export class AgentCheckpointsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async create(values: NewAgentJobCheckpoint): Promise<AgentJobCheckpoint> {
        const [row] = await this.db.insert(agentJobCheckpoints).values(values).returning();
        return row;
    }

    async listForJob(jobId: string): Promise<AgentJobCheckpoint[]> {
        return await this.db.select().from(agentJobCheckpoints).where(eq(agentJobCheckpoints.jobId, jobId)).orderBy(asc(agentJobCheckpoints.step), asc(agentJobCheckpoints.createdAt));
    }
}
