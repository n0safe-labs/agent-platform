import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { EnvService } from '@/config/env/env.module';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService } from '../services/agent-jobs.service';
import {
    MAX_ARTIFACTS_PER_JOB,
    MAX_ARTIFACT_TOTAL_BYTES,
    boundArtifact,
    normalizeArtifactKind,
    normalizeArtifactName,
    type ArtifactKind,
    type ArtifactRecord,
} from './artifacts';

interface ArtifactIndex {
    artifacts: ArtifactRecord[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Bounded text artifacts (test reports, logs, coverage) kept beside the workspace; metadata lives in a small index file. */
@Injectable()
export class AgentArtifactsService {
    constructor(
        private readonly env: EnvService,
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
    ) {}

    private dir(jobId: string): string {
        return join(this.env.get('AGENT_WORKSPACE_ROOT'), 'artifacts', jobId);
    }

    private async readIndex(jobId: string): Promise<ArtifactRecord[]> {
        try {
            const parsed: unknown = JSON.parse(await readFile(join(this.dir(jobId), 'index.json'), 'utf8'));
            if (!isRecord(parsed) || !Array.isArray(parsed.artifacts)) return [];
            return parsed.artifacts.filter(
                (entry): entry is ArtifactRecord =>
                    isRecord(entry) &&
                    typeof entry.name === 'string' &&
                    typeof entry.bytes === 'number' &&
                    typeof entry.createdAt === 'string' &&
                    typeof entry.truncated === 'boolean',
            );
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
        }
    }

    private async writeIndex(jobId: string, artifacts: ArtifactRecord[]): Promise<void> {
        const path = join(this.dir(jobId), 'index.json');
        await mkdir(dirname(path), { recursive: true });
        const temp = `${path}.${process.pid}.tmp`;
        await writeFile(temp, JSON.stringify({ artifacts } satisfies ArtifactIndex, null, 2), { mode: 0o600 });
        await rename(temp, path);
    }

    /** Store one bounded artifact; the same name replaces the previous content. */
    async capture(jobId: string, input: { name: unknown; kind: unknown; content: string }): Promise<ArtifactRecord> {
        await this.jobs.getJobOrThrow(jobId);
        const name = normalizeArtifactName(input.name);
        if (!name) throw new BadRequestException('Artifact name must be 1-80 safe filename characters');
        if (name === 'index.json') throw new BadRequestException('That name is reserved');
        const bounded = boundArtifact(input.content);
        const kind = normalizeArtifactKind(input.kind);
        const records = await this.readIndex(jobId);
        const existing = records.find((artifact) => artifact.name === name);
        if (!existing && records.length >= MAX_ARTIFACTS_PER_JOB) {
            throw new BadRequestException(`A job may keep at most ${MAX_ARTIFACTS_PER_JOB} artifacts`);
        }
        const total = records.reduce((sum, artifact) => sum + artifact.bytes, 0) - (existing?.bytes ?? 0) + bounded.bytes;
        if (total > MAX_ARTIFACT_TOTAL_BYTES) throw new BadRequestException('Artifact storage for this job is full');

        await mkdir(this.dir(jobId), { recursive: true });
        await writeFile(join(this.dir(jobId), name), bounded.text, { mode: 0o600 });
        const record: ArtifactRecord = { name, kind, bytes: bounded.bytes, truncated: bounded.truncated, createdAt: new Date().toISOString() };
        await this.writeIndex(jobId, [...records.filter((artifact) => artifact.name !== name), record].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
        await this.events.record(jobId, 'job.artifact_captured', {
            message: `Artifact ${name} captured (${bounded.bytes} B${bounded.truncated ? ', truncated' : ''})`,
            payload: { name, kind, bytes: bounded.bytes, truncated: bounded.truncated },
        });
        return record;
    }

    async list(jobId: string): Promise<ArtifactRecord[]> {
        await this.jobs.getJobOrThrow(jobId);
        return await this.readIndex(jobId);
    }

    async read(jobId: string, rawName: string): Promise<{ record: ArtifactRecord; content: string }> {
        await this.jobs.getJobOrThrow(jobId);
        const name = normalizeArtifactName(rawName);
        if (!name) throw new NotFoundException('Artifact not found');
        const record = (await this.readIndex(jobId)).find((artifact) => artifact.name === name);
        if (!record) throw new NotFoundException('Artifact not found');
        const content = await readFile(join(this.dir(jobId), name), 'utf8');
        return { record, content };
    }
}

export type { ArtifactKind, ArtifactRecord };
