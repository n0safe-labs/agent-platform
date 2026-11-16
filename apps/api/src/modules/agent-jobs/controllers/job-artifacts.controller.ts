import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { RequireRole } from '@/core/auth/decorators';
import { AgentArtifactsService } from '../orchestration/artifact-store.service';
import { MAX_ARTIFACT_BYTES } from '../orchestration/artifacts';

const MAX_UPLOAD_BYTES = MAX_ARTIFACT_BYTES * 4;

async function readText(request: Request): Promise<string> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        total += buffer.length;
        if (total > MAX_UPLOAD_BYTES) throw new BadRequestException(`Artifact body must be at most ${MAX_UPLOAD_BYTES} bytes`);
        chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/** Bounded text artifacts of a job: capture (plain text body), list, download. */
@Controller('agent-jobs')
export class JobArtifactsController {
    constructor(private readonly artifacts: AgentArtifactsService) {}

    @Get(':jobId/artifacts')
    async list(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
        return { artifacts: await this.artifacts.list(jobId) };
    }

    @Get(':jobId/artifacts/:name')
    async download(@Param('jobId', new ParseUUIDPipe()) jobId: string, @Param('name') name: string, @Res() response: Response) {
        const { record, content } = await this.artifacts.read(jobId, name);
        const type = record.kind === 'coverage' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
        response.setHeader('content-type', type);
        response.setHeader('content-disposition', `attachment; filename="${record.name}"`);
        response.send(content);
    }

    @RequireRole('admin')
    @Post(':jobId/artifacts')
    async capture(
        @Param('jobId', new ParseUUIDPipe()) jobId: string,
        @Query('name') name: string | undefined,
        @Query('kind') kind: string | undefined,
        @Req() request: Request,
    ) {
        if (!name) throw new BadRequestException('Artifact name is required');
        return { artifact: await this.artifacts.capture(jobId, { name, kind, content: await readText(request) }) };
    }
}
