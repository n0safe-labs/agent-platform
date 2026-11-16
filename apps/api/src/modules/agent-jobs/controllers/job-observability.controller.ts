import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { actorLabel } from '@/core/auth/principal';
import { RequireRole } from '@/core/auth/decorators';
import { CrossAgentTraceService } from '../telemetry/cross-agent-trace.service';
import { FailureAutopsyService } from '../telemetry/failure-autopsy.service';
import { CostBreakerService } from '../telemetry/cost-breaker.service';
import { JobBranchingService, type BranchInput } from '../orchestration/job-branching.service';
import { JobDependenciesService, type DependencyInput } from '../orchestration/job-dependencies.service';

const body = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/**
 * Observability reads and controls for one job. Plain REST under the global auth guard: the typed oRPC surface stays
 * unchanged, so the job page can adopt these without a contract release.
 */
@Controller('agent-jobs')
export class JobObservabilityController {
    constructor(
        private readonly trace: CrossAgentTraceService,
        private readonly autopsy: FailureAutopsyService,
        private readonly branching: JobBranchingService,
        private readonly dependencies: JobDependenciesService,
        private readonly breaker: CostBreakerService,
    ) {}

    @Get(':jobId/trace')
    async crossAgentTrace(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.trace.trace(jobId);
    }

    @Get(':jobId/autopsy')
    async failureAutopsy(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.autopsy.autopsy(jobId);
    }

    @Get(':jobId/branches')
    async branches(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.branching.lineage(jobId);
    }

    @RequireRole('admin')
    @Post(':jobId/branches')
    async branch(@Param('jobId', new ParseUUIDPipe()) jobId: string, @Body() raw: unknown) {
        const input = body(raw);
        if (input.eventSeq !== undefined && input.eventSeq !== null && (typeof input.eventSeq !== 'number' || !Number.isInteger(input.eventSeq))) {
            throw new BadRequestException('eventSeq must be an integer');
        }
        if (input.checkpointId !== undefined && input.checkpointId !== null && typeof input.checkpointId !== 'string') {
            throw new BadRequestException('checkpointId must be a string');
        }
        if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') throw new BadRequestException('note must be a string');
        const branch: BranchInput = {
            eventSeq: (input.eventSeq as number | null | undefined) ?? null,
            checkpointId: (input.checkpointId as string | null | undefined) ?? null,
            note: (input.note as string | null | undefined) ?? null,
        };
        return await this.branching.branch(jobId, actorLabel(), branch);
    }

    @Get(':jobId/dependencies')
    async dependencyGraph(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.dependencies.graph(jobId);
    }

    @RequireRole('admin')
    @Post(':jobId/dependencies')
    async addDependencies(@Param('jobId', new ParseUUIDPipe()) jobId: string, @Body() raw: unknown) {
        const input = body(raw);
        const ids = (value: unknown): string[] | undefined => {
            if (value === undefined || value === null) return undefined;
            if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) throw new BadRequestException('blockedBy and blocks must be arrays of job ids');
            return value as string[];
        };
        const dependency: DependencyInput = { blockedBy: ids(input.blockedBy), blocks: ids(input.blocks) };
        return await this.dependencies.add(jobId, dependency, actorLabel());
    }

    @RequireRole('admin')
    @Delete(':jobId/dependencies/:blockerId')
    async removeDependency(
        @Param('jobId', new ParseUUIDPipe()) jobId: string,
        @Param('blockerId', new ParseUUIDPipe()) blockerId: string,
    ) {
        return await this.dependencies.remove(blockerId, jobId, actorLabel());
    }

    @Get(':jobId/cost-breaker')
    async costBreaker(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.breaker.status(jobId);
    }

    @RequireRole('admin')
    @Put(':jobId/cost-breaker')
    async setCostLimits(@Param('jobId', new ParseUUIDPipe()) jobId: string, @Body() raw: unknown) {
        return await this.breaker.setLimits(jobId, body(raw), actorLabel());
    }

    @RequireRole('admin')
    @Post(':jobId/cost-breaker/enforce')
    async enforceCostBreaker(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.breaker.enforce(jobId, actorLabel());
    }
}
