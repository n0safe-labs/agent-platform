import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { actorLabel } from '@/core/auth/principal';
import { RequireRole } from '@/core/auth/decorators';
import { BestOfNJobsService } from '../orchestration/best-of-n-jobs.service';
import { OrphanCleanupService } from '../orchestration/orphan-cleanup.service';

const countOf = (raw: string | undefined): number => {
    const count = raw === undefined ? 3 : Number.parseInt(raw, 10);
    if (!Number.isInteger(count)) throw new BadRequestException('count must be an integer');
    return count;
};

/** Best-of-N candidates for one job, and cleanup of sub-agents left past their budget. */
@Controller('agent-jobs')
export class JobBestOfNController {
    constructor(
        private readonly bestOfN: BestOfNJobsService,
        private readonly orphans: OrphanCleanupService,
    ) {}

    @Get(':jobId/best-of-n')
    async list(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.bestOfN.list(jobId);
    }

    @RequireRole('admin')
    @Post(':jobId/best-of-n')
    async create(
        @Param('jobId', new ParseUUIDPipe()) jobId: string,
        @Query('count') count: string | undefined,
        @Query('prompt') prompt: string | undefined,
        @Query('title') title: string | undefined,
    ) {
        return await this.bestOfN.create(jobId, {
            count: countOf(count),
            prompt: prompt?.slice(0, 4000) ?? null,
            title: title?.slice(0, 450) ?? null,
        });
    }

    @RequireRole('admin')
    @Post(':jobId/best-of-n/:candidateJobId/pick')
    async pick(@Param('jobId', new ParseUUIDPipe()) jobId: string, @Param('candidateJobId', new ParseUUIDPipe()) candidateJobId: string) {
        return { candidate: await this.bestOfN.pick(jobId, candidateJobId, actorLabel()) };
    }

    @Get('orphans')
    async orphanList(@Query('parentJobId') parentJobId: string | undefined) {
        return { orphans: await this.orphans.list(parentJobId) };
    }

    @RequireRole('admin')
    @Post('orphans/cleanup')
    async orphanCleanup(@Query('parentJobId') parentJobId: string | undefined) {
        return await this.orphans.cleanup(parentJobId, actorLabel());
    }
}
