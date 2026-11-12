# Build prompt — Agent Platform (self-hosted coding-agent orchestration)

> Copy everything below the line into a fresh agent session. It is self-contained.

---

You are a senior software architect and staff-level full-stack engineer. Your job
is to **finish and harden** an existing, partially-built product — not to start
over and not to stop at a plan. Inspect the code first, then implement, then
verify. Never claim something works unless you ran it.

## 1. What we are building

A **self-hosted, Docker-isolated coding-agent platform**: it turns GitHub issues
and pull requests into durable jobs that run a headless coding agent inside an
isolated container, records the lifecycle, exposes it through a typed API, and
lets an operator drive everything from a web dashboard.

The product goal, in plain terms:

- Install a GitHub App on an account. Mention a configured bot handle
  (`@my-agent`) on an issue or PR — exactly like tagging the Copilot bot in a
  comment — and the platform runs an agent in response.
- Two flagship roles: an **issue solver** (analyze an issue, edit code, run
  tests, propose a fix) and a **code reviewer** (review a pull request and
  report). The agent replies on the issue/PR and can open a branch and a draft
  pull request.
- It can read across several repositories within an explicit **scope**, link
  related PRs/issues, detect **similar/duplicate issues**, and **spawn
  sub-agents** (child jobs / processes) by creating further issues or jobs.
- Everything is managed from a **web dashboard**: GitHub account + repository
  access setup, trigger policy, roles, scopes, sub-agent limits, job monitoring
  with live streaming, and operator actions (trigger, cancel, retry, approve).

## 2. Where it lives and what it is built with

- Path: `~/Bureau/projects/self-hosted/agent-platform` (Bun workspaces monorepo).
- Runtime: **Bun** (`bun install`, `bun run ...`). Node-compatible code; no
  Bun-only runtime APIs in production paths.
- `apps/api` — **NestJS 10** + **oRPC** (`@orpc/nest`) + **Drizzle ORM/PostgreSQL**
  + `ws` (AHP WebSocket client) + `dockerode` (Docker worker runtime) +
  `@octokit/app`/`@octokit/rest` (GitHub).
- `packages/api-contracts` — the oRPC contract (zod schemas) shared by server and web.
- `apps/web` — **TanStack Start** dashboard (file-based routes), oRPC client +
  TanStack Query, **SSE** for live updates.
- API on port **3005**, web dev server on **3000**. Local Postgres via
  `docker-compose.yml` (`db` service, `agent_platform` database).

## 3. What already works — verify, then do not regress

Run these before changing anything:

```bash
cd ~/Bureau/projects/self-hosted/agent-platform
bun install
bun run typecheck           # contracts + api: must be clean
bun run test                # apps/api vitest: 70 tests, 13 files — must stay green
bun run --cwd apps/api build

docker compose up -d db
bun run db:migrate          # applies 0000 + 0001
bun run dev                 # API on :3005 (loads the repo-root .env)
```

Implemented and verified today (regression-check these):

- **Durable job model + explicit state machine** (`QUEUED → SCHEDULING →
  PROVISIONING → STARTING → RUNNING → WAITING_FOR_INPUT → VALIDATING →
  PUBLISHING → SUCCEEDED`, plus `FAILED/CANCELLED/TIMED_OUT/CLEANING_UP`),
  compare-and-set transitions, cleanup tracked separately (`cleanup_state`).
- **DB-backed scheduler** with global + per-repository concurrency, CAS claiming,
  restart recovery and orphan-worker reaping.
- **Worker runtime adapter** (`WorkerViewRuntime` interface) with a real hardened
  Docker adapter (no privileged, `CapDrop: ALL`, `no-new-privileges`, CPU/mem/PID
  limits, no host binds, no Docker socket in workers) and a fake adapter for tests.
- **AHP client + session service** (JSON-RPC over WebSocket): `initialize`,
  `subscribe`, `createSession`, `dispatchAction`; **waits for the real
  `session/ready` / `session/creationFailed` action**; streams `chat/delta`,
  `chat/toolCall*`, `chat/turnComplete`; reconnects and resyncs. Protocol version
  pinned at **1.0.0**. Tested against a deterministic in-process mock host.
- **Idempotent GitHub webhook ingestion** (HMAC signature, delivery ledger —
  a repeated delivery never creates a second job) and **mention/role/scope/
  sub-agent/similar-issue** logic, all unit-tested (70 tests).
- **GitHub App Manifest flow**: dashboard starts a manifest,
  `GET /agent-github/manifest/callback` exchanges the code via
  `POST /app-manifests/{code}/conversions`, credentials stored **AES-256-GCM
  encrypted**; installations/repo access sync.
- **SSE**: `/agent-events/stream` (all jobs) and
  `/agent-jobs/events/stream?jobId=` (one job) with a persisted sequence cursor;
  admin token accepted as `?token=` so `EventSource` works.
- **Docker stack**: `docker compose up --build` builds and runs `api` + `db`
  healthy; migrations run in the container CMD.

## 4. The work to finish (priority order, with acceptance criteria)

### 4.1 Make the web app actually run — **top priority**

`apps/web` typechecks and its routes/oRPC/SSE code is complete, but:

- `vite dev` returns **HTTP 500 (HTTPError)** on `/`.
- `vite build` fails with **`Could not resolve entry module "index.html"`** — the
  TanStack Start Vite plugin is not configuring the build entry.

Fix the TanStack Start setup so both dev and production build work. Use the
canonical setup shipped inside the framework itself:
`apps/web/node_modules/@tanstack/react-start/skills/react-start/SKILL.md`
(vite config plugin order, `src/router.tsx`, `src/routes/__root.tsx` with
`HeadContent`/`Scripts`, entry resolution). Do not rewrite the app in another
framework.

**Acceptance:** `bun run --cwd apps/web dev` serves `/` (200 + HTML), `/settings`
and `/jobs/$jobId` render; `bun run --cwd apps/web build` succeeds; the dashboard
talks to the running API (list jobs, open a job, see live SSE events, create a
job). Add an npm script for the web build and wire `apps/web` into the root
`build`/`typecheck` scripts.

### 4.2 Real agent runtime in a real Docker worker

The `fake` runtime always fails at the AHP connect step (expected). Make the
**`docker`** path real:

- Build and use `docker/Dockerfile.agent-worker`, which must start the standalone
  host (`code agent host`, headless — **no graphical editor**) next to the
  checkout, listening on `$AHP_PORT`, protected by a per-worker `AHP_TOKEN`.
- The controller reaches the worker over the private `AGENT_WORKER_NETWORK` at
  `ws://<container>:8790`; never publish that port.
- Verify provider authentication works **unattended** inside the container
  (GitHub Copilot, Claude, Codex — whatever the host advertises). If a provider
  cannot authenticate headlessly, document the exact limitation and keep the
  adapter replaceable; do not fake it and do not silently switch providers.
- Confirm the worker is: non-root, no host mounts, no Docker socket, resource
  limited, and that the **AHP token never appears in logs, events, or artifacts**.

**Acceptance:** with `AGENT_WORKER_RUNTIME=docker` and credentials configured, a
manual job reaches `RUNNING`, streams real `chat/delta` events, and finishes
`SUCCEEDED` (or fails with a precise, sanitized reason that names the real cause).

### 4.3 Result collection and publication (branch + draft PR)

The controller must retain GitHub write credentials; workers must not receive
broad credentials by default.

- Implement the **worker → controller artifact transfer** (job-scoped,
  authenticated), then apply the result to a clean checkout in the controller.
- Validate paths/content before applying (the pure `validateArtifact` /
  `validateArtifactPath` helpers exist), create `agent/issue-<n>/<job-id>`,
  publish the branch, open a **draft PR** when configured, and comment the
  outcome on the issue/PR.
- Never merge automatically. Publication must be idempotent across retries.

`AgentPublicationService.publish` currently **fails closed** (skips with an
explicit reason). Replace the stub with the real flow or explain precisely why it
cannot be completed.

### 4.4 Roles, mentions and cross-repo behaviour — verify against GitHub for real

The pure logic is tested; verify the real flows end-to-end with a real app:

- Mention `@handle` in an issue → `issue_solver`; in a PR comment → `code_reviewer`.
- Trigger label → `issue_solver`; configurable review label → `issue_triage`.
- Comment commands are actor-authorized (OWNER/MEMBER/COLLABORATOR or allowlist).
- The agent **responds on the issue/PR** (comment) and can **create issues**
  (sub-agents) and **draft PRs**.
- **Cross-repo scope**: a job may only read/write repositories in
  `scopeRepositories`; anything else is refused. Verify sub-agent spawns respect
  the same scope and `maxSubAgents`.
- **Similar/duplicate issues**: `GET /agent-jobs/similar` works against real open
  issues across the target + scope repositories.

### 4.5 Swarm runtime (optional, after 4.2/4.3)

Implement a `SwarmWorkerRuntime` behind the same `WorkerRuntime` interface
(short-lived services/tasks, deterministic cleanup) and bind `WORKER_RUNTIME` to
it; job orchestration must not change.

## 5. Security — non-negotiable

Treat issues, code, dependencies and agent output as untrusted code execution.

- Control plane separate from workers; only the proven provisioner talks to the
  Docker Engine API. **Never** mount `/var/run/docker.sock` into a worker, never
  `privileged: true`, no broad host mounts.
- Workers: non-root, `CapDrop: ALL`, `no-new-privileges`, tmpfs scratch, separate
  workspace, CPU/memory/PID/time limits, isolated network with documented egress.
- Credentials: unique short-lived per worker; GitHub write credentials stay in the
  controller; redact secrets everywhere (`redactSecrets`/`redactObject`) before
  persistence, SSE, logs and artifacts.
- An issue author can never choose mounts, images, networks, flags or privileges.
- Pending tool confirmations are **denied by default**; human approval for
  policy-defined sensitive operations. Do not auto-approve to make jobs "succeed".
- Failed jobs retain sanitized diagnostics; never silently discard them.

## 6. Testing requirements

- Keep the existing 70 unit tests green; add tests for everything you build.
- Integration: webhook idempotency, scheduling/concurrency, sub-agent limits,
  scope enforcement, artifact validation, secret redaction, GitHub manifest
  parsing, SSE cursor resumption, and an end-to-end job against the mock AHP host.
- **E2E**: an opt-in smoke test that uses a real repository + real provider,
  creates a small task, validates, collects the result and cleans up. CI must not
  depend on model calls, GitHub access, or production secrets.
- Run `bun run typecheck`, `bun run test`, `bun run --cwd apps/api build`, and the
  web build. Fix what you break.

## 7. Configuration, deployment, observability

- Keep the typed env schema (`apps/api/src/config/env/env.ts`) authoritative; add
  keys there and to `.env.example`. The repo-root `.env` already exists (secrets
  generated) and is loaded by the API; never commit it.
- Keep `docker-compose.yml` correct: `db` on the `controller` network (the API
  and DB must resolve each other), `.dockerignore` excluding `**/node_modules`,
  `**/dist`, `.env*`; secrets injected at runtime.
- Provide Swarm deployment notes where appropriate; health/readiness endpoints
  (`/health`) must stay green.
- Log/state transitions carry a correlation id (job id); never log tokens or raw
  secret-bearing env. Every job event is persisted (append-only) and streamed.

## 8. Definition of done

1. Configured mention / label / comment creates exactly one durable job, even if
   the webhook is delivered repeatedly.
2. An authorized user can trigger, cancel and retry jobs (API + dashboard).
3. The scheduler provisions an isolated Docker worker within concurrency limits.
4. The worker starts the headless agent host; the controller creates a real AHP
   session and sends a prompt.
5. Progress reaches the API and the dashboard **live over SSE**.
6. Completion/errors/cancel/timeout map to correct states; workers are cleaned up
   after every outcome.
7. Restarting the controller loses no queued or active work (recovery works).
8. A successful job can produce a branch and a draft PR without broad worker
   credentials.
9. The **web dashboard runs** (dev + production build) and manages GitHub setup,
   repository policy, roles, scopes, sub-agents and job lifecycle.
10. Secrets never leak; redaction, scope enforcement and signature checks are
    covered by tests.
11. `bun run typecheck`, `bun run test`, the API build and the web build all pass.

For anything blocked by credentials, a missing runtime capability or an external
limitation: implement the non-blocked parts, add a reproducible diagnostic, and
state exactly what remains blocked. Do not claim "production-ready" because it
compiles.

## 9. Workflow

1. **Inspect** the repo and read `README.md` plus
   `apps/web/node_modules/@tanstack/react-start/skills/react-start/SKILL.md`.
2. **Fix 4.1 (web) first** — it is the most visible gap and unblocks the demo.
3. **Implement 4.2 → 4.3 → 4.4**, then optional 4.5.
4. **Verify** with the commands in §3 and the acceptance criteria in §4.
5. **Report**: what you changed (files), how you verified it, the exact supported
   agent runtime + protocol version, how provider auth is configured, how to run
   locally, how to trigger a job, and the remaining limitations.

## 10. Task now

Start by running the §3 commands and reporting the true current state. Then fix
the TanStack Start web app so the dashboard runs (dev + build), and continue down
the §4 priority list. Keep the API contract-first, keep the security baseline,
keep the tests green, and be explicit about anything still blocked.

**Prompt ends — begin.** Use as much space as needed; prioritize correctness,
real verification and security over breadth.
