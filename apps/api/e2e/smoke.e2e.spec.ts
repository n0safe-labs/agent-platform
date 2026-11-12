import { execFileSync } from 'child_process';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * OPT-IN smoke test against a RUNNING platform with a REAL repository and a REAL
 * provider. It creates one small job, waits for it, checks the lifecycle, the
 * published result and secret hygiene, then cleans up what it created.
 *
 * Never runs in CI: it needs model credentials and (usually) GitHub access.
 *
 *   E2E_SMOKE=1 \
 *   E2E_API_URL=http://localhost:3005 E2E_TOKEN=<api token> \
 *   E2E_REPO=owner/sandbox-repo E2E_ISSUE=1 \
 *   bun run --cwd apps/api test:e2e
 *
 * Get a token with `docker compose exec api bun run --cwd apps/api cli mint-token e2e admin 1` or from Settings → API tokens.
 *
 * Optional:
 *   E2E_EXPECT_PUBLISH=0        the repo/job is not expected to produce a branch
 *   E2E_LOCAL_GIT_ROOT=/path    local-gateway root: the created branch is deleted afterwards
 *   E2E_GH_CLEANUP=1            delete the created branch/PR via `gh` (uses YOUR gh login)
 *   E2E_TIMEOUT_MS=900000
 */
const enabled = process.env.E2E_SMOKE === '1';
const api = process.env.E2E_API_URL ?? 'http://localhost:3005';
const token = process.env.E2E_TOKEN ?? '';
const repo = process.env.E2E_REPO ?? '';
const issue = Number(process.env.E2E_ISSUE ?? '1');
const timeoutMs = Number(process.env.E2E_TIMEOUT_MS ?? 900_000);
const expectPublish = process.env.E2E_EXPECT_PUBLISH !== '0';

const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT']);
const SECRET_SHAPES = [/ghp_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/, /ghs_[A-Za-z0-9]{20,}/, /sk-[A-Za-z0-9_-]{16,}/, /tkn=(?!\[redacted\])[^\s&"']+/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${api}${path}`, { headers, ...init });
    if (!response.ok) throw new Error(`${path} -> ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
}

let jobId = '';
let branchName: string | null = null;

describe.skipIf(!enabled)('agent platform smoke (real repo, real provider)', () => {
    afterAll(async () => {
        // Best-effort cleanup of everything the run created. Never throws.
        try {
            if (jobId) await fetch(`${api}/agent-jobs/cancel`, { method: 'POST', headers, body: JSON.stringify({ jobId, reason: 'e2e cleanup' }) });
        } catch {
            // ignore
        }
        if (!branchName) return;
        try {
            if (process.env.E2E_LOCAL_GIT_ROOT) {
                execFileSync('git', ['-C', `${process.env.E2E_LOCAL_GIT_ROOT}/${repo}.git`, 'update-ref', '-d', `refs/heads/${branchName}`]);
            } else if (process.env.E2E_GH_CLEANUP === '1') {
                execFileSync('gh', ['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${branchName}`]);
            } else {
                console.warn(`E2E: branch "${branchName}" was left in ${repo}; delete it manually (or set E2E_GH_CLEANUP=1).`);
            }
        } catch (error) {
            console.warn(`E2E cleanup failed: ${error instanceof Error ? error.message : error}`);
        }
    });

    it('is configured', () => {
        expect(token, 'E2E_TOKEN').not.toBe('');
        expect(repo, 'E2E_REPO (owner/name)').toMatch(/^[^/]+\/[^/]+$/);
    });

    it('platform is healthy and the worker runtime is reachable', async () => {
        expect((await call<{ status: string }>('/health')).status).toBe('ok');
        const health = await call<{ workerRuntime: { ok: boolean; name: string; detail?: string } }>('/agent-jobs/runtime/health');
        expect(health.workerRuntime.ok, health.workerRuntime.detail).toBe(true);
        expect(health.workerRuntime.name).not.toBe('fake');
    });

    it('runs a job to a terminal state with a coherent lifecycle', async () => {
        const created = await call<{ job: { id: string } }>('/agent-jobs/create', {
            method: 'POST',
            body: JSON.stringify({
                repositoryFullName: repo,
                issueNumber: issue,
                prompt: process.env.E2E_PROMPT ?? 'Make a tiny, safe change that resolves this issue, run the tests you can, and summarize.',
                idempotencyKey: `e2e-${Date.now()}`,
            }),
        });
        jobId = created.job.id;

        const deadline = Date.now() + timeoutMs;
        let job: Record<string, any> = {};
        while (Date.now() < deadline) {
            job = (await call<{ job: Record<string, any> }>(`/agent-jobs/get?jobId=${jobId}`)).job;
            if (TERMINAL.has(job.state)) break;
            await new Promise((resolve) => setTimeout(resolve, 3000));
        }
        branchName = job.branchName ?? null;
        expect(TERMINAL.has(job.state), `job did not finish in ${timeoutMs}ms (state ${job.state})`).toBe(true);
        expect(job.state, `${job.failureKind}: ${job.failureMessage}`).toBe('SUCCEEDED');

        const { events } = await call<{ events: Array<{ type: string; seq: number }> }>(`/agent-jobs/events?jobId=${jobId}&limit=500`);
        const types = events.map((event) => event.type);
        for (const required of ['job.queued', 'job.provisioning', 'workspace.seeded', 'agent.session.ready', 'job.succeeded', 'job.cleaned']) {
            expect(types, `missing ${required}`).toContain(required);
        }
        expect(events.map((e) => e.seq)).toEqual([...events.map((e) => e.seq)].sort((a, b) => a - b));
        // The real provider produced streamed output.
        expect(types).toContain('agent.turn.delta');
        expect(job.cleanupState === 'done' || job.cleanupState === 'in_progress').toBe(true);

        // Secret hygiene across everything the API exposes for this job.
        const blob = JSON.stringify({ job, events });
        for (const shape of SECRET_SHAPES) expect(blob, String(shape)).not.toMatch(shape);

        if (expectPublish) {
            expect(job.branchName, 'expected a published branch').toMatch(new RegExp(`^agent/issue-${issue}/${jobId}$`));
            expect(job.pullRequestUrl, 'expected a draft PR').toBeTruthy();
        }
    });
});
