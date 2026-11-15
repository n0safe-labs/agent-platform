import { Controller, NotFoundException } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { orchestratorContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import type { AgentMemoryRow } from '@/config/drizzle/schema';
import { AgentCoordinationRepository } from '../repositories/agent-coordination.repository';
import { ActivityService } from '../services/activity.service';
import { OrchestratorService } from '../services/orchestrator.service';
import { SharedMemoryService } from '../services/shared-memory.service';

const memoryView = (row: AgentMemoryRow) => ({
    id: row.id,
    scope: row.scope,
    kind: row.kind,
    title: row.title,
    body: row.body,
    tags: row.tags,
    author: row.author,
    sourceJobId: row.sourceJobId,
    pinned: row.pinned,
    uses: row.uses,
    promotedDocId: row.promotedDocId ?? null,
    updatedAt: row.updatedAt.toISOString(),
});

/** The orchestrator and the shared memory. Members can look; only administrators change anything. */
@Controller()
export class OrchestratorController {
    constructor(
        private readonly orchestrator: OrchestratorService,
        private readonly activity: ActivityService,
        private readonly coordination: AgentCoordinationRepository,
        private readonly memory: SharedMemoryService,
    ) {}

    @Implement(orchestratorContract.overview)
    overview() {
        return implement(orchestratorContract.overview).handler(async () => {
            const [mode, active, messages, log] = await Promise.all([this.orchestrator.mode(), this.activity.snapshot(), this.coordination.recentMessages(60), this.coordination.listLog(80)]);
            return {
                mode,
                active: active.map((job) => ({
                    jobId: job.id,
                    ref: job.ref,
                    title: job.title,
                    state: job.state,
                    repository: job.repository,
                    project: job.project,
                    touched: [...job.touched],
                    claimed: [...job.claimed],
                    parentJobId: job.parentJobId,
                    startedAt: job.startedAt ? new Date(job.startedAt).toISOString() : null,
                })),
                messages: messages.map((row) => ({ id: row.id, at: row.createdAt.toISOString(), source: row.source, kind: row.kind, fromJobId: row.fromJobId, toJobId: row.toJobId, scope: row.scope, body: row.body })),
                log: log.map((row) => ({ id: row.id, at: row.at.toISOString(), level: row.level, kind: row.kind, message: row.message, jobIds: row.jobIds })),
            };
        });
    }

    @RequireRole('admin')
    @Implement(orchestratorContract.setMode)
    setMode() {
        return implement(orchestratorContract.setMode).handler(async ({ input }) => {
            await this.orchestrator.setMode(input.mode, actorLabel());
            return { mode: input.mode };
        });
    }

    @RequireRole('admin')
    @Implement(orchestratorContract.say)
    say() {
        return implement(orchestratorContract.say).handler(async ({ input }) => {
            await this.orchestrator.say({ toJobId: input.jobId ?? null, scope: input.scope, body: input.body, kind: input.kind }, actorLabel());
            return { sent: true };
        });
    }

    @Implement(orchestratorContract.memories)
    memories() {
        return implement(orchestratorContract.memories).handler(async ({ input }) => ({ memories: (await this.memory.list(input.scope)).map(memoryView) }));
    }

    @RequireRole('admin')
    @Implement(orchestratorContract.createMemory)
    createMemory() {
        return implement(orchestratorContract.createMemory).handler(async ({ input }) => ({ memory: memoryView(await this.memory.create(input, actorLabel())) }));
    }

    @RequireRole('admin')
    @Implement(orchestratorContract.updateMemory)
    updateMemory() {
        return implement(orchestratorContract.updateMemory).handler(async ({ input }) => {
            const { id, ...rest } = input;
            const row = await this.memory.update(id, rest);
            if (!row) throw new NotFoundException('Memory not found');
            return { memory: memoryView(row) };
        });
    }

    @RequireRole('admin')
    @Implement(orchestratorContract.removeMemory)
    removeMemory() {
        return implement(orchestratorContract.removeMemory).handler(async ({ input }) => ({ removed: await this.memory.remove(input.id) }));
    }
}
