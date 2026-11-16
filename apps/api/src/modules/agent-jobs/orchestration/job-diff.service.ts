import { Injectable, NotFoundException } from '@nestjs/common';
import { AgentJobsService } from '../services/agent-jobs.service';
import { AgentWorkspaceService } from '../services/agent-workspace.service';
import { validateArtifactPath } from '../utils/artifact';
import { boundText } from '../utils/range-diff';
import { filePatch, parseDiffSummary, type DiffFileStat, type DiffSummary } from './diff-summary';

const MAX_FILE_PATCH_CHARS = 120_000;

const statOf = (value: unknown): DiffFileStat | null => {
    if (typeof value !== 'object' || value === null) return null;
    const entry = value as Record<string, unknown>;
    if (typeof entry.path !== 'string' || typeof entry.additions !== 'number' || typeof entry.deletions !== 'number') return null;
    const status = typeof entry.status === 'string' ? entry.status : 'modified';
    return {
        path: entry.path,
        status: status === 'added' || status === 'deleted' || status === 'binary' ? status : 'modified',
        additions: entry.additions,
        deletions: entry.deletions,
        binary: entry.binary === true,
    };
};

/** Read-only diff views of a finished job: stats from publication, the patch recomputed from git when needed. */
@Injectable()
export class JobDiffService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly workspace: AgentWorkspaceService,
    ) {}

    private async change(jobId: string) {
        const job = await this.jobs.getJobOrThrow(jobId);
        const validation = job.validation ?? {};
        const head = typeof validation.commitSha === 'string' ? validation.commitSha : null;
        if (!job.baseSha || !head) return { job, change: null };
        const change = await this.workspace.diffBetween(job.codePlugin, job.repositoryFullName, { base: job.baseSha, head });
        return { job, change };
    }

    async stats(jobId: string): Promise<DiffSummary & { baseSha: string | null; headSha: string | null; reason: string | null }> {
        const { job, change } = await this.change(jobId);
        if (change) return { ...parseDiffSummary(change.patch, change.truncated), baseSha: change.baseSha, headSha: change.headSha, reason: null };

        // Publication stored the authoritative change set; use it when no commit can be diffed (not published yet, dry run).
        const files = Array.isArray(job.validation?.files) ? job.validation.files.map(statOf).filter((file): file is DiffFileStat => file !== null) : [];
        return {
            files,
            total: files.length,
            additions: files.reduce((sum, file) => sum + file.additions, 0),
            deletions: files.reduce((sum, file) => sum + file.deletions, 0),
            truncated: false,
            baseSha: job.baseSha,
            headSha: typeof job.validation?.commitSha === 'string' ? job.validation.commitSha : null,
            reason: files.length ? null : 'No published change to compare (the job has no commit yet)',
        };
    }

    async file(jobId: string, path: string): Promise<{ path: string; patch: string; truncated: boolean }> {
        if (!validateArtifactPath(path).ok) throw new NotFoundException('File is not part of this change');
        const { change } = await this.change(jobId);
        if (!change) throw new NotFoundException('No published change to read');
        const patch = filePatch(change.patch, path);
        if (!patch) throw new NotFoundException(change.truncated ? 'File patch is not available (the diff was truncated)' : 'File is not part of this change');
        const bounded = boundText(patch, MAX_FILE_PATCH_CHARS);
        return { path, patch: bounded.text, truncated: bounded.truncated || change.truncated };
    }
}
