import { Inject, Injectable, Logger } from '@nestjs/common';
import { mkdir, mkdtemp, rm, writeFile, appendFile } from 'fs/promises';
import { join } from 'path';
import { EnvService } from '@/config/env/env.module';
import { WORKER_RUNTIME, type WorkerRuntime } from '@/core/agent-runtime/worker/worker-runtime.interface';
import { gitText, runGit, tarDirectory } from '@/core/git/git-runner';
import { grantDir, mergeGrants, type RepoGrant } from '../utils/access-requests';
import { CodeGateways } from './repository-gateway';

export const WORKSPACE_DIR = '/workspace';
export const SCOPE_DIR = '.scope';
export const REPOS_DIR = '.repos';
const WORKER_UID = 10001;

export interface SeedInput {
    jobId: string;
    /** Platform plugin that hosts the code. */
    codePlugin: string;
    /** The code repository. */
    repositoryFullName: string;
    targetType: string;
    issueNumber: number;
    baseRef?: string | null;
    baseBranchDefault?: string | null;
    /** Legacy: extra repositories on the same platform, read-only. */
    scopeRepositories?: readonly string[];
    /** Every other repository the job may use, on any code platform (see ProjectAccessService.grantsFor). */
    grants?: readonly RepoGrant[];
    installationId?: number | null;
}

/** A granted repository as it was seeded: `dir` is relative to /workspace; write checkouts record their base. */
export interface SeededCheckout {
    grant: RepoGrant;
    dir: string;
    baseSha?: string;
    baseRef?: string;
}

export interface SeedResult {
    baseSha: string;
    baseRef: string;
    /** Read-only reference repositories that were seeded (names). */
    scopeCheckouts: string[];
    checkouts: SeededCheckout[];
}

/**
 * Moves code between the controller and a worker without ever giving the worker
 * credentials or host mounts:
 *
 *  - seed: the controller clones with its own (read) token, strips the remote and
 *    streams the tree into the worker through the engine API;
 *  - collect: the controller runs `git diff` inside the worker and receives the
 *    patch as bounded bytes. Nothing in it is trusted until re-validated on a
 *    clean checkout (see AgentPublicationService).
 */
@Injectable()
export class AgentWorkspaceService {
    private readonly logger = new Logger(AgentWorkspaceService.name);

    constructor(
        private readonly env: EnvService,
        @Inject(WORKER_RUNTIME) private readonly runtime: WorkerRuntime,
        private readonly code: CodeGateways,
    ) {}

    async seed(workerId: string, input: SeedInput): Promise<SeedResult> {
        const root = this.env.get('AGENT_WORKSPACE_ROOT');
        await mkdir(root, { recursive: true });
        const dir = await mkdtemp(join(root, `${input.jobId.slice(0, 8)}-seed-`));
        try {
            const gateway = this.code.for(input.codePlugin);
            const access = await gateway.access(input.repositoryFullName, 'read', input.installationId);
            const isPr = input.targetType === 'pull_request';
            const baseRef = input.baseRef || input.baseBranchDefault || access.defaultBranch || 'main';
            // Each host names change heads its own way (GitHub refs/pull/N/head, GitLab refs/merge-requests/N/head).
            const fetchRef = isPr ? (gateway.changeRef?.(input.issueNumber) ?? `refs/pull/${input.issueNumber}/head`) : baseRef;

            const repoDir = join(dir, 'repo');
            await mkdir(repoDir);
            const git = (args: string[]) => runGit(args, { cwd: repoDir, env: access.gitEnv, secrets: access.secrets });
            await git(['init', '-q']);
            await git(['fetch', '--depth', '1', '--no-tags', access.cloneUrl, fetchRef]);
            await git(['checkout', '-q', '--detach', 'FETCH_HEAD']);
            const baseSha = await gitText(['rev-parse', 'HEAD'], { cwd: repoDir });
            await rm(join(repoDir, '.git', 'FETCH_HEAD'), { force: true }); // it records the clone URL
            // Keep the worker's checkout from ever being pushable and keep scaffolding out of diffs.
            await appendFile(join(repoDir, '.git', 'info', 'exclude'), `\n${SCOPE_DIR}/\n${REPOS_DIR}/\n`);

            // Other repositories: read grants are reference copies (no .git); write grants are real checkouts pinned to a base,
            // published as their own pull request. Each is fetched with its own platform's read credentials.
            const primary = { codePlugin: input.codePlugin, repository: input.repositoryFullName };
            const legacy: RepoGrant[] = (input.scopeRepositories ?? []).map((repository) => ({ codePlugin: input.codePlugin, repository, access: 'read', purpose: '', baseBranch: null, via: 'legacy' }));
            const scopeCheckouts: string[] = [];
            const checkouts: SeededCheckout[] = [];
            for (const grant of mergeGrants(primary, [...legacy, ...(input.grants ?? [])])) {
                try {
                    const sameHost = grant.codePlugin === input.codePlugin;
                    const otherAccess = await this.code.for(grant.codePlugin).access(grant.repository, 'read', sameHost ? input.installationId : null);
                    const dir = grantDir(grant);
                    const target = join(repoDir, dir);
                    await mkdir(target, { recursive: true });
                    const otherGit = (args: string[]) => runGit(args, { cwd: target, env: otherAccess.gitEnv, secrets: otherAccess.secrets });
                    const ref = grant.access === 'write' ? grant.baseBranch || otherAccess.defaultBranch || 'HEAD' : 'HEAD';
                    await otherGit(['init', '-q']);
                    await otherGit(['fetch', '--depth', '1', '--no-tags', otherAccess.cloneUrl, ref]);
                    await otherGit(['checkout', '-q', '--detach', 'FETCH_HEAD']);
                    if (grant.access === 'write') {
                        const otherSha = await gitText(['rev-parse', 'HEAD'], { cwd: target });
                        await rm(join(target, '.git', 'FETCH_HEAD'), { force: true }); // it records the clone URL
                        checkouts.push({ grant, dir, baseSha: otherSha, baseRef: ref === 'HEAD' ? otherAccess.defaultBranch || 'main' : ref });
                    } else {
                        await rm(join(target, '.git'), { recursive: true, force: true });
                        scopeCheckouts.push(grant.repository);
                        checkouts.push({ grant, dir });
                    }
                } catch (error) {
                    // A repository that cannot be fetched must not fail the job; the prompt only lists what was seeded.
                    this.logger.warn(`Checkout of ${grant.repository} skipped: ${error instanceof Error ? error.message : error}`);
                }
            }

            const tar = await tarDirectory(repoDir, WORKER_UID);
            await this.runtime.putArchive(workerId, WORKSPACE_DIR, tar);
            return { baseSha, baseRef, scopeCheckouts, checkouts };
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }

    /** Stage everything and return the binary patch relative to `baseSha` (bounded). `dir` is a write checkout under .repos/. */
    async collectPatch(workerId: string, baseSha: string, dir?: string): Promise<Buffer> {
        const limit = this.env.get('AGENT_MAX_PATCH_BYTES');
        const base = ['git', '-C', dir ? `${WORKSPACE_DIR}/${dir}` : WORKSPACE_DIR, '-c', 'core.fsmonitor=false'];
        const add = await this.runtime.exec(workerId, [...base, 'add', '-A'], { timeoutMs: 120_000 });
        if (add.exitCode !== 0) throw new Error(`git add failed in worker: ${add.stderr.slice(0, 500)}`);
        const diff = await this.runtime.exec(
            workerId,
            [...base, 'diff', '--cached', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', baseSha],
            { maxStdoutBytes: limit, timeoutMs: 120_000 },
        );
        if (diff.exitCode !== 0) throw new Error(`git diff failed in worker: ${diff.stderr.slice(0, 500)}`);
        return diff.stdout;
    }
}

export async function writeTempFile(dir: string, name: string, content: string): Promise<string> {
    const path = join(dir, name);
    await writeFile(path, content, { mode: 0o600 });
    return path;
}
