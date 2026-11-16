import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { JobDiffService } from '../orchestration/job-diff.service';

/** Diff statistics and one bounded per-file patch, read from the job's published commit. */
@Controller('agent-jobs')
export class JobDiffController {
    constructor(private readonly diff: JobDiffService) {}

    @Get(':jobId/diff')
    async stats(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return await this.diff.stats(jobId);
    }

    @Get(':jobId/diff/files')
    async file(@Param('jobId', new ParseUUIDPipe()) jobId: string, @Query('path') path: string | undefined) {
        return await this.diff.file(jobId, path ?? '');
    }
}
