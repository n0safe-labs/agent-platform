import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeWorkerRuntime } from '@/core/agent-runtime/worker/fake-worker-runtime.service';
import { runGit } from '@/core/git/git-runner';
import { FollowUpService } from './follow-up.service';
import { AgentPublicationService } from './agent-publication.service';
import { AgentWorkspaceService } from './agent-workspace.service';
import type { CodeGateway, PullRequestRef, RepoAccess, WorkGateway } from './repository-gateway';

type RepositoryGateway = CodeGateway & WorkGateway;

/**
 * End-to-end publication test with REAL git. The code host is a local bare
 * repository; the worker is simulated by extracting the archive the controller
 * seeds and running real git commands against it.
 */

const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

class LocalGateway implements RepositoryGateway {
    readonly remotes = new Map<string, string>();
    readonly prs: Array<{ head: string; base: string; draft: boolean; title: string }> = [];
    readonly comments = new Map<string, string>();
    readonly accessCalls: Array<{ repo: string; mode: string }> = [];

    async access(repo: string, mode: 'read' | 'write'): Promise<RepoAccess> {
        this.accessCalls.push({ repo, mode });
        const path = this.remotes.get(repo);
        if (!path) throw new Error(`unknown repo ${repo}`);
        return { cloneUrl: `file://${path}`, gitEnv: {}, secrets: [], defaultBranch: 'main' };
    }
    async findOpenPullRequest(_repo: string, head: string): Promise<PullRequestRef | null> {
        const index = this.prs.findIndex((pr) => pr.head === head);
        return index >= 0 ? { number: index + 1, url: `https://example.test/pr/${index + 1}` } : null;
    }
    async createPullRequest(_repo: string, input: { title: string; head: string; base: string; draft: boolean }) {
        this.prs.push(input);
        return { number: this.prs.length, url: `https://example.test/pr/${this.prs.length}` };
    }
    async upsertComment(repo: string, issue: number, marker: string, body: string) {
        this.comments.set(`${repo}#${issue}#${marker}`, body);
        return this.comments.size;
    }
    readonly reactions: string[] = [];
    async react(_repo: string, target: { issueNumber: number; commentId?: number }, reaction: string) {
        this.reactions.push(`${target.issueNumber}:${target.commentId ?? '-'}:${reaction}`);
    }
    readonly issues: Array<{ repo: string; title: string; body: string }> = [];
    async createIssue(repo: string, input: { title: string; body: string }) {
        this.issues.push({ repo, ...input });
        return { number: 100 + this.issues.length, url: `https://example.test/issues/${100 + this.issues.length}` };
    }
    async getIssue() {
        return { title: 'Bug', body: 'It is broken' };
    }
    formatRef(scope: string, number: number) {
        return `${scope}#${number}`;
    }
}

/** A ticket platform that is NOT where the code lives: comments land here, references look like `PROJ-12`. */
class TicketGateway {
    readonly comments = new Map<string, string>();
    async upsertComment(scope: string, number: number, marker: string, body: string) {
        this.comments.set(`${scope}-${number}#${marker}`, body);
        return this.comments.size;
    }
    async react() {}
    formatRef(scope: string, number: number) {
        return `${scope}-${number}`;
    }
}

const ENV: Record<string, unknown> = {
    AGENT_WORKSPACE_ROOT: '',
    AGENT_MAX_PATCH_BYTES: 1024 * 1024,
    AGENT_MAX_FILE_BYTES: 1024 * 1024,
    AGENT_PUBLISH_DRAFT_PR: true,
};

let root: string;
let bare: string;
let scopeBare: string;
let gateway: LocalGateway;
let ticketGateway: TicketGateway;
let runtime: FakeWorkerRuntime;
let workspace: AgentWorkspaceService;
let publication: AgentPublicationService;
let workerDir: string;
const jobsById = new Map<string, Record<string, unknown>>();

function makeBare(name: string, files: Record<string, string>): string {
    const work = join(root, `${name}-work`);
    mkdirSync(work, { recursive: true });
    git(work, 'init', '-q', '-b', 'main');
    for (const [file, content] of Object.entries(files)) {
        mkdirSync(join(work, file, '..'), { recursive: true });
        writeFileSync(join(work, file), content);
    }
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'init');
    const path = join(root, `${name}.git`);
    execFileSync('git', ['clone', '-q', '--bare', work, path]);
    return path;
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agent-pub-'));
    ENV.AGENT_WORKSPACE_ROOT = join(root, 'ws');
    bare = makeBare('app', { 'a.txt': 'hello\n', 'src/main.ts': 'export {}\n' });
    scopeBare = makeBare('lib', { 'lib.txt': 'library\n' });
    gateway = new LocalGateway();
    gateway.remotes.set('acme/app', bare);
    gateway.remotes.set('acme/lib', scopeBare);
    runtime = new FakeWorkerRuntime();
    const env = { get: (key: string) => ENV[key] } as never;
    ticketGateway = new TicketGateway();
    const code = { for: () => gateway } as never;
    // Work operations go to the platform the job came from: GitHub itself, or the ticket platform.
    const work = { for: (id: string) => (id === 'jira' ? ticketGateway : gateway) } as never;
    workspace = new AgentWorkspaceService(env, runtime, code);
    const registry = { platform: async () => ({ plugin: { getBot: async () => ({ name: 'Atlas' }) }, ctx: { urls: { web: 'http://dash' } } }), primary: async () => ({ plugin: { getBot: async () => ({ name: 'Atlas' }) }, ctx: { urls: { web: 'http://dash' } } }) };
    publication = new AgentPublicationService(env, workspace, code, work, new FollowUpService(registry as never, work), registry as never, { recordRun: async () => undefined } as never, { findById: async (id: string) => jobsById.get(id) ?? null } as never);

    // The simulated worker: real git inside the extracted archive.
    workerDir = join(root, 'worker-workspace');
    runtime.execHandler = async (_id, command) => {
        const [bin, dash, dir, ...rest] = command;
        expect(bin).toBe('git');
        expect(dash).toBe('-C');
        expect(dir.startsWith('/workspace')).toBe(true);
        try {
            const stdout = await runGit(['-C', workerDir + dir.slice('/workspace'.length), ...rest]);
            return { exitCode: 0, stdout, stderr: '' };
        } catch (error) {
            return { exitCode: 1, stdout: Buffer.alloc(0), stderr: String(error) };
        }
    };
});

afterEach(() => jobsById.clear());
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function seedWorker(scope: string[] = []) {
    const handle = await runtime.createWorker({ jobId: 'job', name: 'w', image: 'img', env: {} });
    const seed = await workspace.seed(handle.workerId, {
        jobId: '11111111-2222-3333-4444-555555555555',
        codePlugin: 'github',
        repositoryFullName: 'acme/app',
        targetType: 'issue',
        issueNumber: 7,
        baseRef: 'main',
        scopeRepositories: scope,
    });
    mkdirSync(workerDir, { recursive: true });
    const [{ tar }] = runtime.archives.get(handle.workerId)!;
    execFileSync('tar', ['-x', '-C', workerDir], { input: tar });
    return { handle, seed };
}

function job(seed: { baseSha: string; baseRef: string }, over: Record<string, unknown> = {}) {
    return {
        id: '11111111-2222-3333-4444-555555555555',
        repositoryFullName: 'acme/app',
        sourcePlugin: 'github',
        sourceScope: 'acme/app',
        codePlugin: 'github',
        issueNumber: 7,
        issueTitle: 'Bug',
        role: 'issue_solver',
        baseSha: seed.baseSha,
        baseRef: seed.baseRef,
        ...over,
    } as never;
}

const config = { publishDraftPr: true, baseBranch: 'main', useInstallationId: null } as never;
const remoteHeads = () => git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads');

describe('project repositories', () => {
    it('seeds a write repository as a real checkout and publishes it as its own draft pull request', async () => {
        const handle = await runtime.createWorker({ jobId: 'job', name: 'w', image: 'img', env: {} });
        const seed = await workspace.seed(handle.workerId, {
            jobId: '11111111-2222-3333-4444-555555555555',
            codePlugin: 'github',
            repositoryFullName: 'acme/app',
            targetType: 'issue',
            issueNumber: 7,
            baseRef: 'main',
            grants: [{ codePlugin: 'github', repository: 'acme/lib', access: 'write', purpose: 'shared code', baseBranch: null, via: 'project' }],
        });
        mkdirSync(workerDir, { recursive: true });
        const [{ tar }] = runtime.archives.get(handle.workerId)!;
        execFileSync('tar', ['-x', '-C', workerDir], { input: tar });

        expect(seed.checkouts).toEqual([expect.objectContaining({ dir: '.repos/acme__lib', baseRef: 'main', baseSha: expect.stringMatching(/^[0-9a-f]{40}$/) })]);
        expect(existsSync(join(workerDir, '.repos', 'acme__lib', '.git', 'FETCH_HEAD'))).toBe(false);
        // The main repository never sees the nested checkout.
        expect(readFileSync(join(workerDir, '.git', 'info', 'exclude'), 'utf8')).toContain('.repos/');

        writeFileSync(join(workerDir, '.repos', 'acme__lib', 'lib.txt'), 'library v2\n');
        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: 'done', checkouts: seed.checkouts });

        expect(result.error).toBeUndefined();
        expect(result.published).toBe(true);
        expect(result.extra).toEqual([expect.objectContaining({ repository: 'acme/lib', pullRequestUrl: expect.any(String) })]);
        // The session shows what changed, file by file, per repository.
        expect(result.extra?.[0].files).toEqual([{ path: 'lib.txt', status: 'modified', additions: 1, deletions: 1, binary: false }]);
        expect(git(scopeBare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).toContain('agent/issue-7/');
        // Nothing changed in the main repository: no branch there.
        expect(remoteHeads()).toBe('main');
        expect(gateway.prs).toHaveLength(1);
        expect(gateway.prs[0].draft).toBe(true);
    });
});

describe('seed', () => {
    it('streams the checkout into the worker with no credentials, no remote and no scope leakage', async () => {
        const { seed } = await seedWorker(['acme/lib']);
        expect(seed.baseSha).toMatch(/^[0-9a-f]{40}$/);
        expect(readFileSync(join(workerDir, 'a.txt'), 'utf8')).toBe('hello\n');

        const gitConfig = readFileSync(join(workerDir, '.git', 'config'), 'utf8');
        expect(gitConfig).not.toMatch(/extraheader|token|\[remote/i);
        // reference checkout: present, read-only copy without git metadata
        expect(readFileSync(join(workerDir, '.scope', 'acme__lib', 'lib.txt'), 'utf8')).toBe('library\n');
        expect(existsSync(join(workerDir, '.scope', 'acme__lib', '.git'))).toBe(false);
        // all controller reads, never a write token
        expect(gateway.accessCalls.every((call) => call.mode === 'read')).toBe(true);
    });

    it('never fetches repositories outside the configured scope', async () => {
        await seedWorker([]);
        expect(gateway.accessCalls.map((c) => c.repo)).toEqual(['acme/app']);
        expect(existsSync(join(workerDir, '.scope'))).toBe(false);
    });

    it('keeps scope checkouts out of the collected diff', async () => {
        const { handle, seed } = await seedWorker(['acme/lib']);
        const patch = await workspace.collectPatch(handle.workerId, seed.baseSha);
        expect(patch.length).toBe(0);
    });
});

describe('publish', () => {
    it('applies the worker result to a clean checkout, pushes a branch and opens a DRAFT PR without merging', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'hello\nfixed\n');
        writeFileSync(join(workerDir, 'new.txt'), 'new file\n');
        const mainBefore = git(bare, 'rev-parse', 'main');

        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: 'Fixed it' });

        expect(result.error).toBeUndefined();
        expect(result.published).toBe(true);
        expect(result.branchName).toBe('agent/issue-7/11111111-2222-3333-4444-555555555555');
        expect(result.changedFiles).toBe(2);
        expect(remoteHeads()).toContain(result.branchName);
        // one commit on top of the base; main is untouched (never merged)
        expect(git(bare, 'rev-parse', 'main')).toBe(mainBefore);
        expect(git(bare, 'rev-parse', `${result.branchName}^`)).toBe(seed.baseSha);
        expect(git(bare, 'show', `${result.branchName}:a.txt`)).toBe('hello\nfixed');
        expect(git(bare, 'log', '-1', '--format=%an', result.branchName!)).toBe('agent-platform[bot]');
        expect(gateway.prs).toHaveLength(1);
        expect(gateway.prs[0]).toMatchObject({ draft: true, base: 'main', head: result.branchName });
        expect([...gateway.comments.values()][0]).toContain('Fixed it');
        // write access was requested exactly for the publication step
        expect(gateway.accessCalls.filter((c) => c.mode === 'write')).toHaveLength(1);
    });

    it('is idempotent across retries: same branch, one PR, one comment', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'changed\n');
        const input = { job: job(seed), config, workerId: handle.workerId, resultSummary: 'v1' };

        const first = await publication.publish(input);
        const headAfterFirst = git(bare, 'rev-parse', first.branchName!);
        const second = await publication.publish({ ...input, resultSummary: 'v1 again' });

        expect(second.published).toBe(true);
        expect(second.branchName).toBe(first.branchName);
        expect(git(bare, 'rev-parse', second.branchName!)).toBe(headAfterFirst); // not rewritten
        expect(gateway.prs).toHaveLength(1);
        expect(gateway.comments.size).toBe(1);
        expect([...gateway.comments.values()][0]).toContain('v1 again'); // comment updated in place
    });

    it('updates the job branch when a retry produced a different result', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'attempt one\n');
        const first = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        writeFileSync(join(workerDir, 'a.txt'), 'attempt two\n');
        const second = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });

        expect(second.published).toBe(true);
        expect(git(bare, 'show', `${first.branchName}:a.txt`)).toBe('attempt two');
        expect(gateway.prs).toHaveLength(1);
    });

    it('a ci_fix job pushes onto its parent\'s branch and opens no second pull request', async () => {
        // The parent's run: a branch and a pull request.
        const first = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'parent change\n');
        const parent = job(first.seed);
        const parentResult = await publication.publish({ job: parent, config, workerId: first.handle.workerId, resultSummary: 'parent' });
        expect(parentResult.published).toBe(true);
        const branch = parentResult.branchName!;
        const parentHead = git(bare, 'rev-parse', branch);
        jobsById.set('11111111-2222-3333-4444-555555555555', { ...(parent as object), branchName: branch });

        // The follow-up is seeded from the branch itself, like the scheduler does with `baseRef`.
        rmSync(workerDir, { recursive: true, force: true });
        const handle = await runtime.createWorker({ jobId: 'job2', name: 'w2', image: 'img', env: {} });
        const seed = await workspace.seed(handle.workerId, { jobId: '99999999-2222-3333-4444-555555555555', codePlugin: 'github', repositoryFullName: 'acme/app', targetType: 'issue', issueNumber: 7, baseRef: branch, scopeRepositories: [] });
        expect(seed.baseSha).toBe(parentHead);
        mkdirSync(workerDir, { recursive: true });
        execFileSync('tar', ['-x', '-C', workerDir], { input: runtime.archives.get(handle.workerId)![0].tar });
        writeFileSync(join(workerDir, 'a.txt'), 'parent change\nfix for ci\n');

        const fix = job(seed, { id: '99999999-2222-3333-4444-555555555555', trigger: 'ci_fix', parentJobId: '11111111-2222-3333-4444-555555555555', baseRef: branch });
        const result = await publication.publish({ job: fix, config, workerId: handle.workerId, resultSummary: 'fixed the check' });

        expect(result.error).toBeUndefined();
        expect(result.published).toBe(true);
        expect(result.branchName).toBe(branch);
        expect(result.pullRequestUrl).toBe(parentResult.pullRequestUrl);
        expect(gateway.prs).toHaveLength(1);
        expect(remoteHeads().split('\n').filter((name) => name.startsWith('agent/'))).toEqual([branch]);
        // one more commit on top of the parent's head (a fast-forward, nothing rewritten)
        expect(git(bare, 'rev-parse', `${branch}^`)).toBe(parentHead);
        expect(git(bare, 'show', `${branch}:a.txt`)).toBe('parent change\nfix for ci');
    });

    it('a ci_fix job whose parent recorded no branch still continues the branch it was seeded from', async () => {
        const first = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'parent change\n');
        const parentResult = await publication.publish({ job: job(first.seed), config, workerId: first.handle.workerId, resultSummary: null });
        const branch = parentResult.branchName!;
        rmSync(workerDir, { recursive: true, force: true });
        const handle = await runtime.createWorker({ jobId: 'job2', name: 'w2', image: 'img', env: {} });
        const seed = await workspace.seed(handle.workerId, { jobId: '99999999-2222-3333-4444-555555555555', codePlugin: 'github', repositoryFullName: 'acme/app', targetType: 'issue', issueNumber: 7, baseRef: branch, scopeRepositories: [] });
        mkdirSync(workerDir, { recursive: true });
        execFileSync('tar', ['-x', '-C', workerDir], { input: runtime.archives.get(handle.workerId)![0].tar });
        writeFileSync(join(workerDir, 'b.txt'), 'more\n');
        const result = await publication.publish({ job: job(seed, { id: '99999999-2222-3333-4444-555555555555', trigger: 'ci_fix', parentJobId: 'gone', baseRef: branch }), config, workerId: handle.workerId, resultSummary: null });
        expect(result.branchName).toBe(branch);
        expect(gateway.prs).toHaveLength(1);
    });

    it('still applies to the recorded base commit when the base branch moved meanwhile', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'agent change\n');
        const work = join(root, 'app-work');
        git(work, 'remote', 'add', 'origin', `file://${bare}`);
        writeFileSync(join(work, 'other.txt'), 'someone else\n');
        git(work, 'add', '-A');
        git(work, 'commit', '-q', '-m', 'moved');
        git(work, 'push', '-q', 'origin', 'main');

        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        expect(result.published).toBe(true);
        expect(git(bare, 'rev-parse', `${result.branchName}^`)).toBe(seed.baseSha);
    });

    it('skips cleanly when the agent changed nothing', async () => {
        const { handle, seed } = await seedWorker();
        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: 'nothing to do' });
        expect(result.published).toBe(false);
        expect(result.error).toBeUndefined();
        expect(result.skippedReason).toMatch(/no changes/);
        expect(remoteHeads()).toBe('main');
        expect(gateway.prs).toHaveLength(0);
    });

    it('REJECTS a result containing a symlink and publishes nothing', async () => {
        const { handle, seed } = await seedWorker();
        symlinkSync('/etc/passwd', join(workerDir, 'evil-link'));
        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        expect(result.errorKind).toBe('artifact_rejected');
        expect(result.error).toMatch(/evil-link.*symlink/);
        expect(remoteHeads()).toBe('main');
        expect(gateway.prs).toHaveLength(0);
    });

    it('REJECTS CI workflow edits and nested git metadata', async () => {
        const { handle, seed } = await seedWorker();
        mkdirSync(join(workerDir, '.github', 'workflows'), { recursive: true });
        writeFileSync(join(workerDir, '.github', 'workflows', 'ci.yml'), 'on: push\n');
        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        expect(result.errorKind).toBe('artifact_rejected');
        expect(result.error).toContain('protected path');
        expect(remoteHeads()).toBe('main');
    });

    it('REJECTS oversized files', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'big.bin'), Buffer.alloc(1024 * 1024 + 10, 1));
        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        expect(result.errorKind).toBe('artifact_rejected');
        expect(result.error).toContain('too large');
    });

    it('fails with a sanitized publication error when the patch cannot be collected (size cap)', async () => {
        const { handle, seed } = await seedWorker();
        runtime.execHandler = async () => {
            throw new Error('exec output exceeded the 1048576 byte limit');
        };
        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        expect(result.errorKind).toBe('publication_failure');
        expect(result.error).toContain('exceeded');
    });

    it('rejects a patch that does not apply to the recorded base', async () => {
        const { handle, seed } = await seedWorker();
        runtime.execHandler = async () => ({
            exitCode: 0,
            stdout: Buffer.from('diff --git a/nope.txt b/nope.txt\n--- a/nope.txt\n+++ b/nope.txt\n@@ -1 +1 @@\n-x\n+y\n'),
            stderr: '',
        });
        const result = await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        expect(result.errorKind).toBe('artifact_rejected');
        expect(result.error).toContain('does not apply');
    });

    it('honours publishDraftPr=false without touching the remote', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'x\n');
        const result = await publication.publish({
            job: job(seed),
            config: { ...(config as object), publishDraftPr: false } as never,
            workerId: handle.workerId,
            resultSummary: null,
        });
        expect(result.published).toBe(false);
        expect(result.skippedReason).toMatch(/disabled/);
        expect(remoteHeads()).toBe('main');
    });

    it('reviewers and triage only comment: no branch, no PR, no write token', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'a reviewer must not be able to publish this\n');
        const result = await publication.publish({
            job: job(seed, { role: 'code_reviewer' }),
            config,
            workerId: handle.workerId,
            resultSummary: 'LGTM with nits',
        });
        expect(result.published).toBe(false);
        expect(remoteHeads()).toBe('main');
        expect(gateway.prs).toHaveLength(0);
        expect([...gateway.comments.values()][0]).toContain('LGTM with nits');
        expect(gateway.accessCalls.some((c) => c.mode === 'write')).toBe(false);
    });

    it('a Jira ticket solved in a GitHub repository: PR on the code, answer on the ticket, references in the ticket\'s own form', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'hello\nfixed for the ticket\n');
        const ticket = job(seed, { sourcePlugin: 'jira', sourceScope: 'PROJ', issueNumber: 12, issueTitle: 'Login is slow', issueUrl: 'https://acme.atlassian.net/browse/PROJ-12' });

        const result = await publication.publish({ job: ticket, config, workerId: handle.workerId, resultSummary: 'Cached the session lookup' });

        expect(result.error).toBeUndefined();
        expect(result.published).toBe(true);
        // The pull request is on the CODE repository and tells a reader which ticket it is for.
        expect(gateway.prs).toHaveLength(1);
        const pr = gateway.prs[0] as unknown as { title: string; body: string };
        expect(pr.title).toBe('[agent] Login is slow');
        expect(pr.body).toContain('Refs PROJ-12');
        expect(pr.body).toContain('Ticket: https://acme.atlassian.net/browse/PROJ-12');
        expect(pr.body).not.toContain('#12');
        // The outcome comment goes to the TICKET, not to an issue 12 of the code repository.
        const ticketComments = [...ticketGateway.comments.entries()];
        expect(ticketComments).toHaveLength(1);
        expect(ticketComments[0][0]).toMatch(/^PROJ-12#/);
        expect(ticketComments[0][1]).toContain('https://example.test/pr/1');
        expect(gateway.comments.size).toBe(0);
    });

    it('a GitHub issue in its own repository keeps the short reference', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'x\n');
        await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: 's' });
        const pr = gateway.prs[0] as unknown as { body: string };
        expect(pr.body).toContain('Refs #7');
        expect(pr.body).not.toContain('Ticket:');
    });

    it('leaves no temporary checkouts behind', async () => {
        const { handle, seed } = await seedWorker();
        writeFileSync(join(workerDir, 'a.txt'), 'x\n');
        await publication.publish({ job: job(seed), config, workerId: handle.workerId, resultSummary: null });
        expect(readdirSync(ENV.AGENT_WORKSPACE_ROOT as string)).toEqual([]);
    });
});
