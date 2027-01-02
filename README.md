# Agent Platform

Self-hosted coding-agent orchestration. Turns GitHub issues and pull requests
into durable jobs that run a headless coding agent inside an isolated Docker
(or Swarm) worker, records the lifecycle, publishes results as a **draft** pull
request, and exposes everything through a typed API and a web dashboard.

- **Stack:** Bun workspaces · NestJS 10 · oRPC contracts · Drizzle ORM + PostgreSQL · Vitest · TanStack Start (web).
- **Agent runtime:** the standalone, headless VS Code **Agent Host** (`code agent host`) spoken to over the
  **Agent Host Protocol** (AHP, JSON-RPC over WebSocket), protocol version **1.0.0**
  (tested against host `v1.143.0`, Insiders channel CLI).
- **Providers advertised by that host:** `copilotcli` (GitHub Copilot), `claude`, `codex`.

```
apps/api                NestJS API + orchestration
apps/web                TanStack Start dashboard
packages/api-contracts  oRPC contract (server + client share it)
docker/                 controller image, agent-worker image, TEST-ONLY mock agent host
scripts/e2e-mock.sh     repeatable end-to-end check of the real Docker pipeline (no secrets needed)
```

## Verification status (read this first)

| Area | Status | How it was verified |
| --- | --- | --- |
| Typecheck (sdk, contracts, api, web), `bun run test` (698 tests), API + web builds | ✅ | run locally |
| Web dashboard (`dev` + production `build`) | ⚠️ the pages from before the platforms redesign | rendered in headless Chrome and clicked through end to end against a mock GitHub (setup, bot creation, sign-in, sync, machine user, repo policy, access approval, jobs, viewer view) |
| **Platforms, bindings, AI routing, Jira** (migrations 0008–0010, DI, the main new endpoints: platforms, scopes, bindings save, routing create/test, Jira connect, webhook, jobs, policy save) | ✅ | the real API booted against a throwaway Postgres: platforms listed with their capabilities; Jira connected to a **mock Jira**; a Jira mention webhook (401 without the secret, deduplicated on retry) created a job on `PROJ-12` with its code in another platform's repository and its AI chosen by a routing rule; the bot's comment arrived on the ticket |
| **Project workspace** (extra repositories read/write, instructions, agent access requests + admin approval, one draft PR per written repository), migrations 0013–0014 | ⚠️ unit-tested with **real git** (seeding a write checkout, publishing it as its own PR; the approve/deny/requeue state machine; the `agent-access` parser) | **not run end to end**: no real agent produced an `agent-access` block, and the migrations were generated but not applied to a database |
| **GitLab** (webhook parsing and auth, role lookup, notes upsert, draft MRs, review discussions, commit statuses, OAuth sign-in) | ⚠️ unit-tested against a fake GitLab API | **never run against a real GitLab** (REST shapes follow GitLab's documentation) |
| Dashboard rewrite on shadcn/ui, platform links, sub-agents, session view, platforms off by default, per-platform accounts | ⚠️ **rendered and clicked through in a real browser** against a throwaway Postgres and a local-git platform (jobs, job and session views, sub-agents, approvals, projects editor, links, platforms incl. first-run setup, access, MCP, routing, light/dark, phone width, viewer role, production build) after the last full test run: 734 API tests, 25 agent tests, typecheck clean | **Never run against real GitHub, GitLab or Jira.** Migrations 0013–0016 were applied to an empty database only |
| **Autonomy modes, scoped settings (project/repository/board/epic), `request_context`, `present` cards, chat overflow fix, migration 0017** | ⚠️ **unit-tested, not seen running**: migration 0017 applied, typecheck clean, API 759, native agent 31 and web 22 tests pass. The worker's autonomous rerun loop, the context fetch and the `/scopes` and `present` UI have **not been exercised end to end or seen in a browser** | open *Scoped settings*, create an epic scope, run a job and watch the `settings.resolved` event; run `bun run db:generate` once and check the diff is empty (0017 has no drizzle snapshot) |
| **Tool set, tool styles, style harnesses (Claude Code / OpenCode / VS Code), tool display** | ⚠️ **unit-tested, not seen running**: typecheck clean; API 764, native agent 50 and web 31 tests pass (the tool tests run real `git` and `find`). The style harnesses on a real job, the worker's `AGENT_TOOL_STYLE` / `AGENT_READ_ONLY` wiring end to end and the new tool rows in a browser have **not been exercised** | **rebuild the native worker image** (new file `tool-styles.mjs`), pick a style harness on a project, run a job and read the session |
| **Rich tool output (search by file, coloured diff, terminal, numbered code), width/height caps, live timer** | ⚠️ **unit-tested, not seen in a browser**: typecheck clean, web 43 tests pass (the parsers). The row/group containment, the rich views and the timer have **not been looked at in a real window** | open a session with a long search, a diff and a failing command in a narrow window and check nothing scrolls sideways |
| **`waitingFor` on jobs (answer vs approval), Markdown export of a session** | ⚠️ **unit-tested, not seen running**: typecheck clean, API 764 and web 49 tests pass. The two labels on real parked jobs and the toolbar buttons have **not been looked at in a browser** | park a job on an access request and on a question and compare the labels; copy and download a session |
| **Step budget with a wrap-up step, migration 0018** | ⚠️ **unit-tested, not run on a real job**: migration 0018 applied, typecheck clean, API 765, native agent 48 and web 49 tests pass. A real model's behaviour on the wrap-up turn (some providers are picky about a turn with no tools after tool calls) has **not been observed** | **rebuild the native worker image** (the loop changed), set a project to 5 steps and run a job |
| **Retry with feedback and one-off autonomy, toolbox presets (migration 0019), cost estimate, failures filter, prompt spec** | ⚠️ **unit-tested, not seen running**: migration 0019 applied, typecheck clean, API 785, native agent 48 and web 49 tests pass. The retry dialog, the preset on a real job, the cost chip and the failures button have **not been looked at in a browser** | set `AGENT_MODEL_PRICES`, retry a job with a note, set a project to Read-only and confirm the agent gets no write tools |
| **Typed inputs: combobox, tag list, name pattern builder, path rule builder, number field** | ⚠️ **unit-tested, not seen in a browser**: typecheck clean, web 58 tests pass (the pattern builders: composing, reading back, round-trips, path validation). The five controls and where they replaced free text have **not been rendered** | open Scoped settings, Links, Routing and a project's Limits tab; add a pattern, a path rule, a label and a model, on a narrow window too |
| **Platform dimensions for scoped settings (Jira board/epic/sprint/component…, GitHub organization/board/milestone, GitLab group/epic…)** | ⚠️ **unit-tested, never run against a real platform**: typecheck clean, API 811 and web 58 tests pass (rules, ordering, the Jira context from a fake, declarations). The suggestion lists, the GitHub Projects and GitLab context, and the editor/tester have **not been tried against a real Jira, GitHub or GitLab or seen in a browser** | in Scoped settings pick *Jira · Epic*, check the epics are yours; run a ticket under one and look for `settings.resolved`; repeat for a GitHub Projects board and a GitLab group |
| **Strict typed integration settings: new setting kinds, server-side validation as you edit, provider generation settings, harness and webhook settings** | ⚠️ **unit-tested, not seen running**: typecheck clean, API 803, native agent 51 and web 58 tests pass. The debounced field errors, the grouped forms, the decimal stepper and the Overview links have **not been looked at in a browser**, and a real model's reaction to temperature, token cap and reasoning effort has not been observed | **rebuild the native worker image**; open Integrations, edit a provider, a harness and the webhook (try an invalid value and watch Save) |
| **Guided questions** (rich form types, wizard, sandboxed HTML, API-side validation) and **the agent's `request_access` tool with ticket-named grants** | ❌ **written after the last test run and not executed**: the shared form model + 13 tests and the answer API (28 tests) passed before the sandbox changed; the form UI (`question-form.tsx`, `question-controls.tsx`), the `request_access` tool, ticket-named grants and their tests have **not been compiled, run or seen in a browser** | run `bun run typecheck`, `bun run test` (api), `node --test docker/native-agent/agent-loop.test.mjs`, `bun run --cwd apps/web test`, then try the seeded wizard |
| **Effort tiers with advisor and verifier, adaptive output style, extra ticket comments, shared memory, agent-to-agent messages and claims, the global orchestrator, `/orchestrator` page, migration 0020** | ⚠️ **partly verified**: typecheck clean and the unit suites passed (API 856, web 58, native 66); the compose stack builds and starts. Migration 0020 ran at start-up on a fresh database (check the API log). The orchestrator tick, memory retrieval, side effects and the page have **not been seen running**, and no real job has run | run a job, open `/orchestrator`, `bun run db:generate` and check the diff is empty |
| **Reviews of anything, testing with HTTP and a browser, open-ended environments, web access, capability requests, knowledge bases, extension and knowledge plugins, the platform tool server (knowledge/memory/environment/ticket tools with approval for sensitive actions), the assistant (chat), the central settings store and Settings page, dynamic selects (model pickers), the regrouped dashboard and Integrations hub; migrations 0021–0028** | ⚠️ **compiled and unit-tested, never run**: typecheck is clean in all four packages; API 1132, web 168, native agent 127 and the example plugins' tests pass. **Not run**: migrations 0021–0028 against a database, any SQL (including the jsonb `appliesTo` query and the settings store), the image build with Chromium, real Chromium/Playwright (redirect routing is assumed), real DNS and SearXNG, the generic range diff against a real host, the platform tool server from a real worker (including its lazy module lookups), the chat against a real model, and every new page and the picker in a browser | apply the migrations (the API does it at start-up), rebuild images, then walk through: Integrations → connect a provider and pick a model; Settings → turn web access on; ask the assistant to review a pull request; let a job write a knowledge note |
| **Repository insight (pull requests, commits, releases, branches, checks) for GitHub and GitLab; the assistant's new tools, confirmation cards, message actions, rename/pin/export and the richer chat UI; CI follow-up on failing checks; migrations 0029–0031** | ⚠️ **compiled and unit-tested, never run against real services**: typecheck is clean in all four packages; API 1267, web 236, native agent 127 pass. **Not run**: the new migrations, any real GitHub or GitLab call (the insight code is tested with fakes; GitLab response fields are from memory of the v4 API), real `check_suite`/`workflow_run` payloads (the App must deliver those events and have checks and actions read access), a real `ci_fix` run end to end, the assistant against a real model (prompt wording untried), and every new chat component in a browser | rebuild, then in the chat: “review the latest pull request of <repo>” should list pull requests, propose, and start a review on Confirm |
| **Real Jira Cloud** (REST calls, webhook shapes, ADF) | ❌ **not verified** | follows Atlassian's documentation; tested against fakes only |
| **Reconnecting an App and replacing its private key** (lookup, generated webhook secret, wrong key refused, right key installed, old key revoked, setup session retired) | ✅ | the real API against a throwaway Postgres and a **mock GitHub that verifies the RS256 App JWTs** with real RSA keys; real GitHub not exercised |
| New dashboard pages: Integrations, Platforms (choice cards, step-by-step connect for GitHub and Jira, Generate for the Jira secret, Replace credentials), Policies with the code binding, AI routing | ✅ rendered and clicked through, no browser errors | headless Chrome against the real API and web dev server (throwaway Postgres, mock GitHub and Jira) |
| Assign work across platforms, the job page's source/code lines | ⚠️ typechecked and built, **not rendered** | |
| Worker image builds; host starts headless; hardening | ✅ | real container, inspected live (see Security) |
| Controller → worker over private network, token auth | ✅ | real AHP handshake with the real host |
| Checkout seeding, result collection, validation, branch push, draft-PR record, cleanup | ✅ | real Docker + **mock** agent host + local git host (`scripts/e2e-mock.sh`) |
| Restart recovery, orphan reaping | ✅ | controller restarted mid-job |
| Swarm runtime | ✅ | against an isolated Docker-in-Docker swarm (lifecycle, exec, hardening) |
| Signed webhook triggers (mention / PR comment / labels / auth / idempotency) | ✅ | signed deliveries sent to the running API |
| Authentication: first-run setup, App creation, **Sign in with GitHub**, roles, access requests, the bot (name check, sync, pickers, machine user, labels), webhook triggers by tag/label/assignment, CSRF, API tokens, logout | ✅ | `scripts/e2e-auth.sh` against a real stack with a **mock GitHub** (real github.com sign-in not yet exercised) |
| **Unattended provider authentication → a real model turn** | ❌ **not verified** | needs a provider credential (see below) |
| **Real GitHub App: manifest, installations, push, PR, comments, similar issues** | ❌ **not verified** | needs a GitHub App; code paths exist and are unit-tested only |
| Chat action shapes after `session/ready` (`chat/delta`, tool calls, `turnComplete`) | ⚠️ unverified against a real host | implemented from the protocol docs; verified only against the mock |

What a real, credential-less run does today (verified against the real host): the job is provisioned, the
checkout is seeded, the host is reached, and the job **fails fast with a precise, sanitized reason**:

> `Provider "copilotcli" requires authentication for GitHub Copilot (https://api.github.com) and no credential is configured for it`

## Architecture

```
GitHub webhook ─┐  (any work-source platform: GitHub, Jira...; /webhooks/<platform>)
Jira webhook ───┤
Manual API ─────┼─► AgentTriggerService ─► AgentJobsService (durable job + state machine)
                │                                   │
                │                        Postgres: agent_jobs / agent_job_events /
                │                        agent_repository_configs / agent_webhook_deliveries
                │                                   │
                │                     AgentSchedulerService (DB-backed, interval)
                │                                   │
                │                        AgentWorkerService (pipeline)
                │                         ├─ WorkerRuntime (WORKER_RUNTIME token)
                │                         │    ├─ DockerWorkerRuntime (dockerode)
                │                         │    ├─ SwarmWorkerRuntime  (single-replica services)
                │                         │    └─ FakeWorkerRuntime   (tests/local)
                │                         ├─ AgentWorkspaceService   seed checkout / collect patch
                │                         ├─ AgentSessionService ─► AgentHostClient (AHP)
                │                         ├─ AgentPublicationService validate → branch → draft PR
                │                         ├─ AgentSpawnService       agent-requested issues/sub-agents
                │                         └─ cleanup (stop + remove worker)
                │                                   │
                └──────────────────────► AgentJobEventsService (persisted + redacted + SSE)

WorkGateway  (port: comments, reactions, follow-up items)  ◄── the job's SOURCE platform (GitHub, Jira...)
CodeGateway  (port: clone, push, pull requests)            ◄── the job's CODE platform  (GitHub, local git...)
BindingService:  work scope ──► code repository           (Jira project PROJ ──► github:acme/app)
AI routing:      work ──► provider + model                (first matching rule; else the policy's own)
```

A job remembers where the request came from (`sourcePlugin`, `sourceScope`) and where the code lives (`codePlugin`,
`repositoryFullName`). They are the same for a GitHub issue in its own repository and different for a Jira ticket solved in
a GitHub repository: the checkout, branch and pull request go to the code platform, the answers go back to the ticket.

### How code moves (workers hold no credentials)

1. **Seed.** The controller clones with its own short-lived, read-only, per-repository token (passed to git
   through environment variables, never written to disk), strips the remote, and streams the tree into the
   worker's `/workspace` through the Docker API (`putArchive`). No host bind mounts. Other in-scope repositories
   are copied read-only (no `.git`) under `/workspace/.scope/`.
2. **Run.** The controller opens an AHP session (`workingDirectories: file:///workspace`) and sends the prompt.
3. **Collect.** The controller runs `git add -A && git diff --binary <baseSha>` inside the worker (`exec`,
   bounded output, job-scoped by container id). Nothing in that patch is trusted yet.
4. **Validate + publish.** The patch is applied to a **clean checkout of the recorded base commit**; the change
   set is **recomputed by the controller** and validated (no symlinks/submodules/special modes, no `.git*` paths,
   no `.github/workflows/**`, no `.scope/**`, size limits). Only then is it committed by the platform bot,
   pushed to `agent/issue-<n>/<job-id>`, and opened as a **draft PR**. It never merges. Retries converge on the
   same branch, PR and comment (idempotent).

**Follow up on failing checks.** Off by default. With the setting `agents.ciFollowUp` on (Settings, Agents; a project may
override it), a failed or timed-out check suite or workflow run on a pull request an agent opened starts a follow-up
run (trigger `ci_fix`, role issue solver) that reads the failing checks and pushes a fix to the **same branch and pull
request**; no second pull request is opened. `agents.ciFollowUpRounds` (1 to 5, default 2) bounds the rounds per pull
request; when the last round still fails the agent posts one comment naming the checks that still fail and stops. Only
branches that start with `agent/` are considered, only while the pull request is open and no run of that pull request is
active, and at most one follow-up starts per branch every two minutes. Why a delivery did nothing is recorded on the
job (`ci.followup_skipped`). The GitHub App must be subscribed to the `check_suite` and `workflow_run` events (they are
not in the App manifest's default events, and reading checks needs the `checks` and `actions` read permissions).

## Job lifecycle

`QUEUED → SCHEDULING → PROVISIONING → STARTING → RUNNING → VALIDATING → PUBLISHING → SUCCEEDED`, with
`WAITING_FOR_INPUT`, `CLEANING_UP` and the failure states `FAILED`, `CANCELLED`, `TIMED_OUT`. Transitions are
validated and applied with a compare-and-set. Cleanup is tracked separately (`cleanup_state`). Failure kinds
include `artifact_rejected`, `publication_failure`, `agent_failure`, `agent_host_unreachable`,
`controller_restart`, `timeout`.

## Security

Verified on a live worker container: uid 10001 (non-root), all capabilities dropped, `no-new-privileges`,
memory/CPU/PID limits, `Init`, tmpfs `/tmp`, **no mounts, no published ports, no Docker socket**, and an
environment containing only `AGENT_PROVIDER`, `AHP_PORT`, `AHP_TOKEN` (+ operator-allowlisted model keys).

- **Credentials.** GitHub write credentials never reach workers. Provider credentials are controller-held and
  sent to the host over AHP `authenticate`; model API keys can be forwarded only by operator allowlist
  (`AGENT_WORKER_ENV_ALLOWLIST`). An issue author can never choose images, mounts, networks, flags or privileges.
- **AHP token.** Per worker, unique. The real host accepts it **only** as the `?tkn=` query parameter (an
  `Authorization` header is rejected with 403). The host prints it in its start-up banner, so the worker
  entrypoint redacts that output; the token is also removed from the host process environment, moved to a 0600
  tmpfs file, and redacted from errors, events and controller logs (checked: not present in worker logs,
  controller logs, events or job rows).
- **Trigger hardening.** Mentions fire only on events that create new text (comment/issue/PR created), the author
  is always authorized (`OWNER|MEMBER|COLLABORATOR` or allowlist), bot-authored events are ignored (no self-trigger
  loops), unconfigured repositories are ignored, PR auto-review is opt-in, webhooks are HMAC-verified and
  idempotent on the delivery id.
- **Agent-requested actions.** An agent can only *ask* for issues/sub-agents (a fenced `agent-spawn` block in its
  final answer). The controller validates it against scope, `createIssues`/`createSubAgents`, and `maxSubAgents`
  **before** touching GitHub, redacts it, and audits every decision.
- **Tool confirmations** are denied by default; nothing is auto-approved to make a job succeed.
- **Several controllers on one Docker engine:** set a unique `AGENT_INSTANCE_ID`; only same-id workers are reaped.

### Known limitations (deliberate, documented)

- **Egress.** Workers have normal outbound internet access (the provider needs it). Restrict it with your
  network/firewall policy if required.
- **Workers can reach the controller API** on the shared `workers` network. The management API is bearer-protected
  and webhooks are HMAC-checked, but a stricter topology (separate ingress network) is recommended in production.
- **The AHP token exists on the worker's disk** (the host's endpoint registry) and is readable by the agent's
  own user. It only protects that single, throwaway worker.
- **The controller holds the Docker socket** (`api` service in `docker-compose.yml`): whoever controls the
  controller controls the host's Docker. Keep it private and protect who can sign in as an administrator.
- **Swarm** pins tasks to the node whose engine the controller talks to, because `putArchive`/`exec` are node-local.
- The VS Code CLI is subject to Microsoft's license terms; review them before operating it as a service.

## Authentication

There are no shared admin tokens. Everything except `GET /health`, the signed webhook and the OAuth endpoints is
private by default (a global guard; routes opt out with `@Public()`).

- **Sign in with GitHub** through the platform's own GitHub App (OAuth web flow). The GitHub user token is used once
  to read the profile and is never stored. State is bound to a short-lived cookie; the post-login redirect is
  validated (no open redirect).
- **Who may sign in:** only accounts in the **Users** list (Access). Nobody types a login: a person who is refused is
  recorded as an **access request** (identity straight from GitHub's OAuth reply) and an admin approves them with a role;
  collaborators can also be added from a picker (re-verified against GitHub by id). The account that created the
  bot is always an administrator. `AUTH_ADMIN_LOGINS` / `AUTH_ALLOWED_LOGINS` seed more (the older
  `AUTH_ADMIN_GITHUB_LOGINS` / `AUTH_ALLOWED_GITHUB_LOGINS` still work). A user is
  bound to GitHub's immutable account id on first sign-in, so a recycled login cannot take over an account.
- **Roles:** `admin` (everything) and `viewer` (read-only: all non-GET requests are refused). User and token
  management is admin-only. The platform refuses to disable/remove yourself or the last active administrator.
- **Sessions:** random 256-bit cookie (`HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS), only its SHA-256 is stored,
  default 7 days, revoked on sign-out or when a user is disabled. Cookie sessions also require an allowed `Origin`
  on every state-changing request (CSRF). The dashboard and API must be the **same site** (e.g. `localhost` ports, or
  sibling subdomains).
- **API tokens** (Access → API tokens, or the CLI) for scripts/CI: `Authorization: Bearer apt_…`, hashed at rest,
  shown once, optional expiry, revocable, admin or viewer. Tokens in URLs are not accepted; a bad Bearer never falls
  back to a cookie. SSE uses the cookie.
- **Audit:** the actor on jobs comes from the authenticated principal, never from a client header.
- **First run (bootstrap):** before a GitHub App exists nobody can sign in with GitHub, so the API prints a one-time
  **setup code** at boot (`docker compose logs api | grep "Setup code"`, or set `AUTH_SETUP_CODE`). It opens a
  1-hour *setup session* that can only create the GitHub App (confined by path: it cannot read jobs or manage users),
  is rate-limited (5 tries / 10 min), and stops working the moment an App exists.
- **Recovery** (needs shell access to the container, which is the trust boundary):
  `docker compose exec api bun run --cwd apps/api cli add-admin <github-login>` and
  `... cli mint-token <name> [admin|viewer] [days]`.
- `AUTH_BASE_URL` is the stable, browser-facing API URL registered on the App as redirect/callback (default
  `http://localhost:9005`, the published API port); it is deliberately **not** the tunnel hostname, which changes on every restart.

## Quick start

```bash
bun install
cp .env.example .env            # fill in secrets (the repo-root .env is loaded by the API; never commit it)
docker compose up -d db
bun run db:migrate              # applies every pending migration
AGENT_ENABLED=true AGENT_WORKER_RUNTIME=fake bun run dev     # API :9005 (API_PORT), no Docker, no model
bun run dev:web                 # dashboard :9000
```

```bash
bun run typecheck && bun run test
bun run build                   # api + web
```

### Everything in Docker, with a public webhook URL (Cloudflare tunnel)

```bash
bash scripts/dev-up.sh          # db + api + web + ingress + Cloudflare quick tunnel; prints the URLs
bash scripts/dev-up.sh logs     # follow api + tunnel
bash scripts/dev-up.sh down     # stop (keeps the database volume)
```

Dashboard `http://localhost:9000`, API `http://localhost:9005`, database `localhost:9432`: the published ports are all in the
9000 range (override with `WEB_PORT`, `API_PORT`, `DB_PORT` in `.env`; inside the containers the services keep their own
3000, 3005 and 5432, so nothing else needs to change). The tunnel (`cloudflare/cloudflared`, no account
needed) points at an **nginx ingress that forwards only `POST /webhooks/github`**;
the API, dashboard, sign-in, SSE and `/health` stay on localhost and return 404 from the internet (verified through the tunnel). The script passes
the tunnel hostname to the API as `PUBLIC_API_URL`, which is used for the GitHub App's webhook URL and manifest
redirect. A quick-tunnel hostname changes on every tunnel restart, so at boot the API re-registers the current URL
on an already-created App (`PATCH /app/hook/config`). Invalid webhook signatures get HTTP 401 (visible in GitHub's
delivery log), missing headers 400.

**Your own domain (stable URL).** A quick-tunnel hostname is random and changes on every start. To use a domain you own
(for example `agent.sebille.dev`) set `PUBLIC_HOSTNAME` and `CLOUDFLARE_TUNNEL_TOKEN` in `.env`, then run
`bash scripts/dev-up.sh` again: it detects them and starts the `domain-tunnel` service (compose profile `domain`)
instead of the quick tunnel. One-time Cloudflare setup (remotely managed tunnel, no certificate files):

1. Zero Trust, Networks, Tunnels, **Create a tunnel** (Cloudflared); copy its token into `CLOUDFLARE_TUNNEL_TOKEN`.
2. In that tunnel add a **Public hostname**: your hostname, service type **HTTP**, URL **`http://ingress:8080`** (the form requires the `http://` prefix). Cloudflare
   creates the DNS record in your zone for you.

`PUBLIC_API_URL` then defaults to `https://<PUBLIC_HOSTNAME>` (an explicit `PUBLIC_API_URL` still wins), and that is the
address used for the GitHub App's webhook. It goes through the same nginx ingress as the quick tunnel, so only
`POST /webhooks/<plugin>` is public; the dashboard, API, sign-in and SSE stay on localhost. The token is kept out of the
API container and out of the process arguments. Without the script: `docker compose --profile domain up -d`.

To test with GitHub: open the dashboard and enter the one-time **setup code** printed by `dev-up.sh` (also in
`docker compose logs api | grep "Setup code"`), name your bot on the **Platforms** page and create it, sign in with the same GitHub
account when GitHub sends you back (it becomes the first administrator), install the App on a repository (access and
repositories appear on their own: nothing to press), enable the repository under **Policies**, then tag the bot in an issue
comment. **Platforms** shows the exact webhook address to register and a **Recent arrivals** table: every delivery with what
it did, or why it did nothing (no bot, repository not enabled, actor not allowed, no code binding...). Without a provider
credential (`AGENT_PROVIDER_GITHUB_TOKEN`) the job is created and provisioned, then fails fast with a precise reason.

The web image builds with Vite 8 and runs on **Node** (`apps/web/server.mjs`): Bun 1.2.x cannot load React's server
build. `VITE_API_URL` is compiled into the browser bundle (the API as seen from your browser).

### Real Docker workers

A job runs in a throwaway container made from a **worker image** that must exist on the machine. There are two, and the
provider decides which one a job uses. `docker compose up` builds both when they are missing:

| Image | For | Notes |
| --- | --- | --- |
| `agent-platform-worker:native` | **9router** and any OpenAI-compatible API (the platform's own agent loop) | small, nothing downloaded at run time |
| `agent-platform-worker:local` | GitHub Copilot, Claude, Codex (the VS Code agent host) | the first build downloads about 640 MB; Microsoft's CLI under its own licence terms |

```bash
docker compose up -d --build    # api runs INSIDE the compose networks so it can resolve worker names
# .env: AGENT_ENABLED=true  AGENT_WORKER_RUNTIME=docker
```

A missing image is reported with the exact command to build it, instead of Docker's bare "No such image".
The VS Code image pre-fetches the host's server payload at build time so workers start in well under a second. It starts
`code agent host --host 0.0.0.0 --connection-token-file …` (headless, no editor).

### Services on your machine (9router, Ollama...)

Inside a container, `127.0.0.1` is the container itself. The API and every worker can instead reach the machine that runs
Docker at **`host.docker.internal`**, so a 9router on your machine is `http://host.docker.internal:20128/v1` (set it as both
the API address and the worker address). The service must listen on `0.0.0.0`: on `127.0.0.1` only, no container can reach it.
If the address is a loopback one the provider says so, with this fix, and refuses a job whose workers could only reach it.

Workers get the mapping from `AGENT_WORKER_EXTRA_HOSTS` (default `host.docker.internal:host-gateway`; empty cuts workers off
from the host; not applied by the swarm runtime). **What that means:** an agent running in a worker can reach every port your
machine publishes on all interfaces. That is why the compose file publishes the **database on `127.0.0.1` only** (`DB_BIND`),
verified: a container using the host mapping cannot reach a loopback-published port, while tools on your machine still can.
The API (`9005`) and the dashboard (`9000`) stay reachable by workers; the API needs a login or token for everything but
`/health` and the webhooks. Anything else you run on this machine that listens on all interfaces is reachable by workers too.

### Provider authentication (unattended)

The host advertises per-provider `protectedResources` over AHP. The controller reads them and:

| Provider | Configure | How it is authenticated |
| --- | --- | --- |
| `copilotcli` | `AGENT_PROVIDER_GITHUB_TOKEN` (a GitHub token with Copilot access) | sent via AHP `authenticate` for `https://api.github.com` |
| `claude` | `ANTHROPIC_API_KEY` in the controller env **and** in `AGENT_WORKER_ENV_ALLOWLIST` | forwarded to the worker as an env var |
| `codex` | `OPENAI_API_KEY` likewise | forwarded to the worker as an env var |

If a provider declares a *required* resource with no credential, the job fails immediately with the message above.
The provider is never silently switched (`copilot` is accepted only as a documented alias for `copilotcli`, and the
alias is recorded as an event). **These three paths are implemented but have not been run with real credentials.**
The adapter (`AgentSessionService`) is replaceable if a provider cannot authenticate headlessly.

### The harness (the instructions the agent runs under)

The system prompt is a plugin kind (`harness`), not a constant. The built-in **Default engineer** keeps the safety
rules and adds an operator-editable **Additional instructions** box in Integrations; a custom harness returns a
different prompt entirely. Only one harness is enabled at a time — enabling another switches to it. It applies to the
platform's own runtime (9router / OpenAI-compatible); the VS Code hosts carry their own prompts. The controller resolves
it per job and passes it to the worker as `AGENT_SYSTEM_PROMPT` (the worker keeps its own copy as a fallback).

One example ships in `examples/plugins/harness-reviewer/index.mjs`: a review-first prompt with a "Review focus" setting.
Copy it into `PLUGINS_DIR` (or install it from an https URL with its SHA-256), enable it, and it replaces the default.

### Asking instead of guessing

When the request is ambiguous or misses information only the requester has, the native agent can call
`request_information` with up to five precise questions. The run stops cleanly instead of inventing a task:

1. the job moves to **Waiting for input** (the worker is removed; it no longer holds a slot while parked),
2. the questions are posted on the issue (when the policy's follow-up level is not `off`) and recorded as
   `agent.questions`,
3. the job page shows the questions with an answer box; `POST /agent-jobs/answer` (or the dashboard) appends the Q&A to
   the task and queues a fresh attempt with a new worker,
4. the next run continues from that information; the agent is told to ask again only if something material is still
   missing. "Let it decide" answers with a request to proceed on the best reasonable assumption and explain it.

### Configuring providers, harnesses and notifiers (strict)

Every setting of an integration is declared in its manifest with a **kind**, and the server checks every value against it
before anything is saved. The dashboard asks the server's `plugins.validate` while you edit (after a short pause), shows the
reason next to the field, and keeps *Save* off while anything is refused; a value that passes one passes the other. Kinds:
`text` (length, regular expression and the hint to show), `url` (`httpsOnly`), `secret`, `select` (options with hints),
`multiselect` (options, at least / at most), `toggle`, `number` (range, step, unit, whole or decimal) and `list` (each item
checked against a pattern and a length, duplicates dropped, a cap). Settings carry a `group`, so a form reads as sections.
Saving `null` clears a setting back to its default. The Integrations page now names what stops each kind from being ready, and
links to it.

**AI providers** (OpenAI-compatible endpoints): *Connection* (address, worker address, key), *Model* (default model with a
format check, **reasoning effort**, **temperature** 0 to 2, **most tokens per answer**), *Behaviour* (reflection) and
*Reliability* (**time allowed per model call** 10 to 900 s, **retries** 0 to 6, with growing pauses). They reach the worker as
`AGENT_REQUEST_TIMEOUT_SECONDS`, `AGENT_MODEL_RETRIES`, `AGENT_TEMPERATURE`, `AGENT_MAX_OUTPUT_TOKENS` and
`AGENT_REASONING_EFFORT`; a setting that is not set is not sent, so a provider that does not know it is never asked for it.

**Harnesses** (the built-in one and the three style harnesses): *Tools* (the tool names the model sees, and a multiselect of
which tools it gets), *Behaviour* (reflection, overriding the provider's for the run), *Answers* (language, summary shape:
structured, brief or detailed; diagrams and small demos on or off) and *Instructions* (a list of extra rules, then free
text). The prompt, the tool style, the tool subset and the reflection all follow them.

**Notifications** (webhook): *Connection* (address, format, signing secret, **require https**, which refuses plain http unless it
is local), *What to send* (**events** as a list of the six kinds, **kinds of work**, **only these projects** as patterns),
*Message* (prefix; include the outcome text or only the headline and links) and *Delivery* (time allowed, at most 4 s because
the platform cuts a notifier off at 5). The old three-way *What to send* preset is honoured until events are chosen.

### Typed inputs

Where the right answer is usually one of a few known things, the dashboard offers a control for it instead of a text box:
a **combobox** (search a list, optionally use a value that is not in it) for projects, repositories, boards, epics, the
comment command and the repository to add; a **tag list** (chips, add by picking or typing, with a reason when a value is
refused) for labels and model allow-lists, with models suggested by the allowed providers; a **name pattern builder**
(*Anything / Exactly / Starts with / Ends with / Contains*, plus the name picked from what the platforms know) for the
project, repository and link patterns in links, routing rules and scoped settings, which shows the pattern it composes and
reads an existing one back; a **path rule builder** (*a folder / a file type anywhere / in the root / a file name / one
file / custom*, shown in words next to the real pattern, with one-click sets such as lock files, CI, migrations and
environment files); and a **number field** with steppers, limits, a unit and an "inherit" state for step budgets and
sub-agent limits. Free text stays where it is the point: instructions, notes, questions to the agent, URLs and secrets.

### Autonomy, scoped settings, context and cards

**Autonomy.** A project is `interactive` (the agent may ask questions and request access) or `fully autonomous`. In an
autonomous run the question tool is not even offered; if a model asks anyway (or a provider without that tool stops to ask),
the controller answers for the requester ("decide with the most reasonable, least risky assumption and list your
assumptions") and runs the task again, at most four times before it parks the job as usual. Access requests are not left
for an administrator either: only repositories a platform link already allows are granted, everything else is declined on
the spot (recorded as denied by "autonomous mode", so it is never re-granted) and the agent continues without it, saying in
its summary what is left and where it belongs.

**Scoped settings** (sidebar: *Scoped settings*, API `scopes.*`). Settings for part of the work, layered over the project's
own configuration when a job runs: autonomy, toolbox, instructions, harness, draft PR, access requests, follow-up issues,
sub-agents and their limit, step budget, allowed/blocked paths. **What a setting can be scoped to is what the platform has**:
each platform declares its *work dimensions* in the SDK (`WorkDimension`, `dimensions` and `dimensionValues` on the work
source facet) and each ticket reports the values it has (`context` of `getIssue`).

| Platform | Dimensions |
|---|---|
| Jira | project (key), board, epic, sprint, component, issue type, label |
| GitHub | organization, repository (the work scope), Projects board, milestone, label |
| GitLab | group, project, milestone, epic (tiers that have them), label |
| any | the **code repository** the change is made in (on whichever code platform), and the work scope as `project` |

A setting names a platform and one of its dimensions ("Jira · Epic", "GitHub · Projects board"), then a name pattern that is
built, not typed, with suggestions from the platform (epics of a project, boards, components, issue types, labels, groups).
A ticket with several values (two components, two sprints) matches when any of them does. When several settings apply, the
broader dimension goes first and the more specific one wins single values (by the platform's own ranks, else: organization or
group, project, repository, board, milestone, epic, sprint, component, issue type, label); instructions of every matching
scope are kept, general first, and path rules only add. *Try it* describes a ticket in its platform's own terms and shows what
applies. The Integrations page lists what each platform groups work by. Boards are those of the ticket's project (Jira
Software), not necessarily the one it sits on; a bot without Jira Software or Projects access simply has none, and a platform
without epics never matches an epic. Settings saved before this keep working (an older one with no platform applies to any
platform that has that dimension). A scope needs a repository configuration to layer on, except autonomy, which also works
without one.

**More context, on request.** The agent is told where the ticket sits (epic, parent, boards, labels) and can call
`request_context` for another ticket (`PROJ-12`, `owner/name#7`, optionally `jira:` / `github:` in front), the parent/epic of
this ticket, similar past tickets, or what the project can reach. Like `request_access` it ends the turn on a fenced
`agent-context` block (strict schema, at most five); the controller fetches only what the project may see (its own project,
or a target a platform link allows with *Pickers*), adds it to the instructions labelled as untrusted data, and runs the
task again (bounded like the other automatic reruns).

**Showing more.** The `present` tool puts a card in the session without ending the turn: title and tone, markdown, key
facts, progress, checklist, table, links and sandboxed HTML. The API validates every card (lengths, http(s) links only);
the transcript renders it and the search covers it. The chat column never scrolls sideways: wide tables and code scroll
inside their own box.

### Care, comments, shared memory and the orchestrator

**How much care a task gets (`effort`: auto, quick, standard, thorough).** `auto` assesses the ticket (length, listed requirements, hard or easy wording, labels, how many repositories it may write to, an epic above it, other agents working nearby). *Quick* runs the agent alone; *standard* adds a **verifier** that reads the change against the ticket after the run and, on a blocking finding, sends the agent back for one fix round; *thorough* also runs an **advisor** before the work starts. Reviews and triage never get phases. Both helpers are read-only by construction (their toolbox has no write tools) and can never fail a job: if one cannot run, a card says so and the run goes on. The tier is recorded as an `effort.assessed` event and can be pinned per project, repository or scope.

**Visuals only when they earn their place.** Summaries, PR/MR text, ticket comments and answers no longer carry a diagram, table or demo by default. The default harness says most answers need none, and allows several when each shows something different. The harness settings were reworded (*Allow diagrams*, *Allow small interactive demos*) and the summary format default is now `adaptive`.

**Extra comments.** With follow-ups on, the agent may add up to 5 comments of its own on the ticket (plan, finding, hand-off), each with a key so a later one edits it, next to the one status comment. Follow-ups *off* mutes them.

**Shared memory.** Agents save a few lasting facts per run (`remember`); people curate them in *Orchestrator → Memory*. At the start of a run the platform retrieves the memories that best match the ticket (lexical BM25 over title, body and tags, with pinned ones first; no embeddings, so nothing leaves the controller) and puts them in the agent's instructions. `request_context` also accepts `memory` (search words) and `activity`.

**Other agents.** A run is told who else is working in the same project or repository, on which files (read from their recorded tool calls, plus what they declared with `declare_work`) and what was said to it (`message_agents`, the orchestrator, people). Sub-agents of the same parent are not treated as strangers.

**The orchestrator.** Every `ORCHESTRATOR_INTERVAL_SECONDS` (default 30) it looks at all active jobs. Modes (*Orchestrator* page, or `ORCHESTRATOR_MODE` for the default): `off`, `advise` (default: it messages the agents involved and logs what it saw) and `act` (also holds a queued job that would collide, and stops a running job that changed the same files as an earlier one, once, queueing it again behind the other with a note). It never edits code. Limits: a running agent only hears a message when it next asks (`request_context` → `activity`) or when it is queued again; there is no live push.

### Reviews of anything, and testing on environments

A review is not tied to one integration or one shape. **Reviews** (dashboard page, `reviews.create` API, the assistant, or a comment) take a **target**, a **mode** and your own **instruction**:

| Target | What the agent gets |
|---|---|
| url | any pull/merge request, issue, commit, release, compare or tree link; see below |
| ticket | the ticket; "is it clear, complete, testable?" |
| pull request | the PR diff (as before) |
| release | the diff against the previous release (or the one you name) and the commit list |
| range | the diff between two refs (`main..release/1.4`) |
| commits | each commit's diff, labelled, for an explicit list of shas |
| repository | the checkout at a ref, optionally some paths to concentrate on |
| diff | a pasted patch (up to 200k characters, stored on the job) as the change under review |
| text | a pasted document (up to 60k characters: an ADR, a runbook) as the text under review |
| task | nothing to read: the instruction is the work |

**Mode** picks the role: `review` (code reviewer; triage for a ticket), `test` (`qa_tester`: also exercises an environment) or `investigate` (new read-only `investigator`: answers a question, no findings format, no test report). The **instruction** is given to the agent as its task (with `focus`, if any, after it). Where it runs is a work `scope`, or only a `repository` (`owner/name`, or `<code platform>:owner/name`): the project bound to that repository is used, else the repository is its own scope on a platform that is both a source of work and a code host (a prefix is required when several qualify).

**Links.** The platform asks each enabled platform plugin first (the optional `resolveUrl(ctx, url)` of the plugin SDK, so a plugin can own the links of an unusual host), then a generic recogniser: GitHub-style (`/pull/N`, `/issues/N`, `/commit/SHA`, `/releases/tag/T`, `/compare/a...b`, `/tree/REF/path`, also Gitea or Enterprise hosts) and GitLab-style (`/-/merge_requests/N`, `/-/issues/N`, `/-/commit/SHA`, `/-/releases/T`, `/-/compare/a...b`, nested groups), matched to the enabled code platform whose configured address (or, with none configured, `github.com` / `gitlab.com`) is the link's host. Otherwise the request is refused with what was understood.

**Diffs on any host.** A range, release or commit list uses the host's own `review.rangeDiff` when it has one; if it is missing or fails, the controller fetches just those refs over git (`git fetch --filter=blob:none`, or a depth-bounded fetch when the server refuses filters) into a temporary directory using the host's read credentials, runs `git diff base...head` / `git show`, and returns at most 180k characters (flagged when cut). Fetching by commit needs full shas on most hosts.

Comments, after the bot's handle or the comment command: `review release v1.4.0 since v1.3.2`, `review range a..b`, `review commits 1a2b3c4 5d6e7f8`, `review ticket`, `test on staging`, `test release v1.4.0`, each optionally ending in `focus: …`. A bare `review` keeps its old meaning. A release or commit review belongs to no ticket: its result is on the job page, and is also posted when you give a ticket or pull request number to report on.

**Testing** is a role (`qa_tester`, "Test it"). It never changes the repository. It can call `http_request` and drive a headless browser (`browser_open`, `browser_snapshot`, `browser_click`, `browser_fill`, `browser_screenshot`, `browser_console`), but only against the environments registered for the project, the repository or the whole organisation, plus its own sandbox (`localhost`: it may start the project's app there). Every request, redirect and browser sub-request is checked again inside the worker. **Production and protected environments are read-only** (GET/HEAD) whatever anyone says; any other environment accepts changes only after an administrator confirmed it and allowed writes.

**Environments** (dashboard page): people register them; agents record what they find (`register_environment`, always *proposed* until confirmed) and say what they lack (`request_environment`, shown as an open request you resolve or decline). The **kind is any label** (`staging`, `qa-eu`, `customer-demo`): what an environment may do is decided by `protected` (on, or kind `production`, means read-only: GET/HEAD only, whatever else is set) and `allowWrites` (only for a confirmed, unprotected one). An environment has more **endpoints** (web, API, admin, docs... each `{name, url, type}`; every http(s) endpoint is reachable by the test tools like the base address), free **facts** (`region: eu-west`), and `appliesTo` (other projects or repositories it also serves, so their runs see it). **Attached context**: notes, knowledge sources or pages, and memories can be linked to an environment; a tester gets the notes (1500 characters each), the titles of linked knowledge, the top four search hits (linked knowledge first, else the project's) and linked memories in its prompt. Notes carry conventions ("staging is at …, log in with the qa account"), never secrets. Agents read environments with `request_context` kind `environments`; conventions that are not about one environment belong in shared memory. Each run ends with an `agent-test-report` block; its checks are stored, shown on the page, and set the environment's last result.

Limits to know: the platform does not start environments itself (an agent can start the app inside its own sandbox when the repository says how); there is no credential store, so test accounts are described in notes; a browser needs the `agent-platform-worker:native` image rebuilt (it now ships Chromium).

### Web access and more tools for the built-in agent

The built-in agent has three new groups of tools; `docker/native-agent/TOOLS.md` lists every tool, its arguments and when it is offered.

- **The web**, off by default: `AGENT_WEB_MODE=off|allowlist|public`. `web_fetch` returns a page as markdown, the browser tools open pages that need scripts or clicks, and `web_search` appears when `AGENT_SEARCH_URL` points at a SearXNG-compatible endpoint. `allowlist` reaches only `AGENT_WEB_HOSTS` (and subdomains); `public` reaches any public address, and private, loopback, link-local and cloud-metadata addresses are always refused, re-checked on every redirect. Only GET and HEAD are sent, so a page cannot be made to submit data. Registered test environments stay reachable whatever the mode. Web text is labelled untrusted and the prompt forbids sending code or ticket content to a site. A browser's per-request DNS check narrows, but does not close, the rebinding window; `web_fetch` pins the vetted address.
- **Code intelligence**, always on and read-only safe: `git_log`, `git_show`, `git_blame`, `read_many_files`, `outline`.
- **`explore`**: delegates a search to a read-only sub-agent with its own context and returns only its answer. Turn off with `AGENT_EXPLORE=0`.

Workers sit on a private Docker network, so `run_command` (curl, package managers) can still reach the internet if the network allows it; the web policy governs the web tools, not a shell. Use the project's tool preset (`no-shell` or `read-only`) when that matters.

### What an agent can ask for (`request_capability`)

Besides repositories (their own flow) and context (`request_context`), an agent that cannot finish can ask the platform for: **web hosts** to read, **more steps or minutes**, a **credential** by name, an **MCP tool server** that is switched off, a **bigger worker** (memory, CPUs), or a **person's approval** before a risky action. It ends its turn with an `agent-capability` block; the platform validates it and decides, then runs the job again with a note saying what was granted or refused.

- **Who decides:** a rule the operator set (`AGENT_AUTO_APPROVE`, default `budget`, only within fixed limits: +100 steps, +60 minutes, 4 GB, 2 CPUs; `web_host` can be added), or a person on the `/requests` page. Credentials, tool servers and approvals are never automatic. Autonomous jobs never wait: anything that needs a person is refused on the spot and the agent carries on with what it has.
- **Durations:** a decision lasts for the job, a week or the project (approvals, budget and resources are always for one job). Grants can be revoked.
- **Credentials:** only names in `AGENT_REQUESTABLE_SECRETS`, with the value read from the controller's environment. An approved credential is an environment variable in that job's worker and is visible to commands it runs, so approve it only for jobs you trust; it never appears in the prompt.
- **Web:** approving hosts gives that job allowlist-mode web access even when the global mode is `off`.
- **Hard ceilings:** 200 steps, 120 minutes, 8 GB, 4 CPUs and 8 hosts per request, whoever approves.

### The dashboard and where settings live

The sidebar has a few plain sections: **Assistant** and **Jobs**; **Work** (Reviews, Activity); **Context** (Knowledge, Environments); **Inbox** (repository access, agent requests and people asking to sign in, one entry for admins); **Setup** (Integrations, Projects, Project rules, Settings); **Admin** (People). AI routing and scoped settings are tabs of Project rules. Integrations is one hub with tabs for connections, AI providers, notifications, knowledge connectors, extensions and MCP servers; each card says what it gives agents, whether it works, and the one thing to do next.

Settings live in four places, each for one kind of thing:
- **Settings page** (platform behaviour: web access, approvals, assistant, orchestrator, limits): a typed registry, stored in the database with an audit trail, resolved project, then global, then the environment variable, then the built-in default. The page shows where each value comes from. Environment variables keep working as the defaults. Rule of thumb: if it is about how agents behave everywhere or per project, it is here.
- **Integration settings** (credentials, endpoints, default model): on each integration, from its manifest. Anything the plugin can list (models, projects) is a searchable select with a "type a value" fallback, and settings a model does not support are hidden or marked "not confirmed".
- **Project policies, rules and scoped settings**: per project, repository, board or epic.
- **Environments and knowledge**: their own pages; agents read them and write to them by default.

### Agents are ready by default

Every agent gets the platform tool server without any setup: knowledge search, read and write (an automatic "Project notes" source per project and "Team knowledge" for the organisation), memory, environments and tickets. Reading and the job's own ticket are free. Anything sensitive (creating tickets, commenting on other tickets, writing to the organisation-wide source or to plugin sources) answers `needs_approval`, and the agent asks with a `request_capability` of kind `action`; a person decides on the Inbox, for the job, a week or the project.

### Tools, tool styles and harnesses

**Tools of the platform's own agent** (all confined to the checkout; `.git` is off limits, `.scope/` is read-only):
`list_files`, `read_file`, `search`, `find_files`, `write_file`, `replace_in_file`, `delete_file`, `move_file`, `run_command`,
`git_status` and `git_diff` (read-only: the agent can review its own work), and `todo_write` (a plan the session shows as one
live checklist card that updates in place). Besides those, the loop itself offers `request_information`, `request_access`,
`request_context` and `present`, plus any MCP tools. A review or a triage (`AGENT_READ_ONLY`) is never given the tools that
change files, whatever the prompt says; `AGENT_TOOLS` narrows the set further.

**Tool styles.** A harness may ask for another agent's vocabulary (`AGENT_TOOL_STYLE`): Claude Code (`Read`, `Edit`, `Write`,
`Bash`, `Grep`, `Glob`, `LS`, `TodoWrite`), OpenCode (`read`, `edit`, `write`, `bash`, `grep`, `glob`, `list`, `todowrite`)
or the VS Code agent (`read_file`, `replace_string_in_file`, `create_file`, `run_in_terminal`, `grep_search`, `file_search`,
`list_dir`, `manage_todo_list`). Only names and argument spellings change; every call is mapped back to the same confined
tools, and the platform's own names keep working if a model mixes them up. A custom harness returns
`profile() { return { toolStyle, tools } }` next to `systemPrompt()` (SDK: `HarnessProfile`).

**Harnesses.** Besides *Default engineer* there are three built in: **Claude Code style**, **OpenCode style** (with a *Build*
and a read-only *Plan* mode) and **VS Code agent style**. They are prompts and tool vocabularies on the platform's own agent
with any OpenAI-compatible model: **they are not Claude Code, OpenCode or VS Code.** The real vendors' agents are a different
axis, the *provider*: Claude, GitHub Copilot and Codex already run through the VS Code agent host (where their own prompt and
tools apply and a harness cannot change them). A real OpenCode runtime is not built: it would be a new provider with its own
worker image.

**The session shows what a call did**, whatever the agent calls it: *Edited src/a.ts +3 −1* with the change as a diff,
*Ran `bun test`* with its exit code and the command, *Searched TODO · 12 matches*, an MCP call with its server, a plan as a
checklist; the raw input stays one click away. A group reads "3 reads · 2 edits · 1 command" with a strip of the call icons
(failed ones in red) and shows its latest 25 calls (the rest on request). An open call shows its output in the form it has: a
search **grouped by file** with line numbers, a `git diff` **coloured**, a command in a **terminal** with its exit code and
stderr apart, a file **with line numbers**, a listing or `git status` as a list; a failed call opens with a short error
banner. The agent's raw text is always one click away ("Raw output"). A running call counts up live. Every box is capped in
rows, height and width and scrolls inside itself: a tool call can never widen the chat.

**Waiting, said precisely.** A job in *Waiting for input* now says what it waits for in the list, the job page and the
sub-agent rows: **Waiting for answer** (the agent asked) or **Waiting for approval** (an administrator must decide on
repository access). The API adds `waitingFor` (`answer`, `access` or `null`) to every job; one query marks a whole page.

**Export.** The session toolbar copies or downloads the session as Markdown: the ticket and its facts, the agent's words,
what it did (one line per call, no tool output), questions, cards (tables and checklists included) and the changed files.

### MCP servers (pluggable context and tools)

**Integrations is not the only registry**: **MCP servers** (admin → MCP servers) stores HTTP MCP servers with an
encrypted bearer token. At job start the native agent connects to every enabled server, lists its tools and offers them
next to the built-in file/shell tools; tool calls and their outputs land in the session like any other tool. A server
that cannot start is skipped, never failing the run. Servers must be reachable from the worker containers:
`http://host.docker.internal:PORT` for one on this machine, bound to `0.0.0.0`.

### The agent session (read-only, full)

The job page no longer prints one timeline row per tool call. Everything the agent did is folded into a single
**Agent session** row (live dot while it runs; `#session` deep-links it) that opens a read-only chat window built from
the shadcn/ui AI primitives (`message`, `bubble`, `message-scroller`, `marker`, `trace`).

Recorded per run, redacted before it is stored:

| What | Event | Shown as |
| --- | --- | --- |
| the task | `job.prompt` (when the trigger supplied one) or the issue title | the first message |
| what it says | `agent.turn.delta` | message bubbles |
| what it thinks | `agent.reasoning` | a collapsible **Reflection** block |
| tools | `agent.tool.started` / `completed` | one line per tool, opening to each call's input and output |
| the run's shape | `agent.reflection.mode` | the modal subtitle (`reflection brief`) |

**Reflection** is a provider setting (Integrations → the provider → Reflection, env `AGENT_REFLECTION`):
`off`, `brief` (a short thought per step), `full` (all recorded reasoning) or `auto` — a small, cheap model call decides
per job. It reaches the worker as an environment variable; nothing is stored on the job.

The final answer is rendered as GitHub-flavoured markdown. A fenced `mermaid` block is drawn as a diagram and a fenced
`html` block is rendered as a small interactive app in a sandboxed iframe (no same-origin access, no cookies). The
Outcome card above it summarises what changed, which files were touched, the checks that ran, and the agent's own
review-style summary — the same shape CodeRabbit posts, built from the session instead of guessing.

### Triggering a job

```bash
# TOKEN: Access → API tokens, or:  docker compose exec -T api bun run --cwd apps/api cli mint-token me admin 1 | tail -1
curl -X POST http://localhost:9005/agent-jobs/create \
  -H 'content-type: application/json' -H "authorization: Bearer $TOKEN" \
  -d '{"repositoryFullName":"acme/app","issueNumber":1,"prompt":"Print hello"}'
```

| Source | Configuration |
| --- | --- |
| Tag the bot (`@<bot>`) in a new issue / issue comment → `issue_solver`; in a PR comment → `code_reviewer` | derived from the bot name |
| Apply the bot's label (`<bot>`) → `issue_solver` | derived from the bot name |
| Apply `<bot>-review` → `issue_triage` (no code changes) | derived from the bot name |
| Assign an issue/PR to the linked **machine user** → solver / reviewer | Bot page → Assign work to the bot |
| Comment command | `commentCommand` (default `/agent run`), authorized actors only |
| PR opened / ready for review | `autoReviewPullRequests` (**off by default**) |
| Manual / Retry | `POST /agent-jobs/create`, `POST /agent-jobs/retry` |

Nothing runs unless the repository config has `enabled: true`.

### Agent-requested issues and sub-agents

When `createIssues` + `createSubAgents` are on, the prompt tells the agent it may end its answer with:

````
```agent-spawn
{"requests":[{"repository":"owner/name","title":"short title","body":"what and why","role":"issue_solver"}]}
```
````

The controller refuses anything out of scope, over `maxSubAgents`, or disabled, and records each decision as a job event.

### Structured reviews (inline comments + a required check)

A `code_reviewer` job does not just comment on the PR. The code host's review API is used, so the findings land where a
reviewer expects them:

1. The controller asks the code host for the **diff of the PR** (`refs/pull/N/head` is the head commit only) and puts it
   in the prompt; past 180 KB it says the diff is truncated and the agent reads files instead.
2. A review check (`Agent review`) is created as `in_progress` when the worker starts, so the PR never looks untouched,
   and is closed as `cancelled` if the job fails — a required status can never hang.
3. The agent ends its answer with one fenced block:

````
```agent-review
{"summary":"one paragraph","findings":[{"severity":"critical|major|minor|info","title":"...","body":"...","file":"src/a.ts","line":42,"suggestion":"optional replacement line"}]}
```
````

4. The controller parses it as untrusted input (paths validated with the artifact rules), sorts worst first, and posts one
   review with up to 30 inline comments (`suggestion` blocks are applyable) plus a summary. A finding that cannot be
   attached to a line keeps its place in the summary instead of failing the review.
5. `critical`/`major` → `REQUEST_CHANGES` and a failing check; anything else → a plain `COMMENT` review and a green check,
   so style nits never block a merge. Without the block, the plain report is posted as before.

The App needs the `checks: write` permission for the check run (reconnect an existing App to pick it up; without it the
review is still posted, just without a check). Any code host can offer this through the SDK's optional
`CodeGateway.review`; Jira has none, and a review on a ticket degrades to a comment.

## Tests

```bash
bun run test                                  # 628 unit/integration tests; no Docker, GitHub or model needed
bash scripts/e2e-mock.sh                      # real Docker pipeline with a mock agent host; no secrets needed
bash scripts/e2e-auth.sh                      # sign-in/roles/CSRF/tokens against a stack with a mock GitHub
E2E_SMOKE=1 E2E_TOKEN=… E2E_REPO=owner/sandbox E2E_ISSUE=1 \
  bun run --cwd apps/api test:e2e             # OPT-IN: real repo + real provider; never runs in CI
```

Highlights: state machine and CAS conflicts; trigger policy and real GitHub payload shapes; webhook idempotency;
sub-agent limits and scope; artifact/change-set validation; **seed → worker edit → collect → validate → apply →
push against real git** (symlinks, workflow edits, oversize, base-moved, idempotent retry); secret redaction
including AHP tokens; SSE cursor resumption (no gaps/duplicates); AHP client and session lifecycle against a mock
host that mirrors the real one (`?tkn=` auth, `copilotcli`, `authenticate`, readiness race, host loss);
worker security baselines for both runtimes.

### Check the API against its contract

`bun run smoke` walks the whole API contract, calls every read-only (`GET`) procedure on a **running** API and checks each
response against its output schema. It catches the case where a handler's answer no longer fits the contract (the dashboard
then shows a 500 on that page) and unit tests do not, because nothing else exercises the real HTTP surface.

1. Get an admin token: dashboard, People, API tokens, create one with the admin role (shown once). Or from a shell:
   `docker compose exec -T api bun run --cwd apps/api cli mint-token smoke admin 1 | tail -1`.
2. Run it:

```bash
export SMOKE_TOKEN=<token>                    # SMOKE_API_URL defaults to http://localhost:9005
bun run smoke                                 # from the repository root, against a locally running API
docker compose exec -e SMOKE_TOKEN=<token> api bun run smoke   # inside the container (API on localhost:9005 there)
bun run smoke -- --only agentJobs,knowledge   # only these routers/procedures (prefixes)
bun run smoke -- --skip-external              # leave out procedures that reach the code host or other outside systems
bun run smoke -- --json --base-url http://host:9005 --timeout 20000
```

Reading the output: one line per procedure with its status, HTTP code and time, then a summary.
`ok` is fine; `http-error` shows the status and the first 200 characters of the body; `schema-mismatch` lists up to five
issues as `path: message` (for example `jobs.3.trigger: Invalid option`), which is the exact field the handler got wrong;
`network-error` is a timeout or refused connection; `skipped` says why. Procedures that reach the code host or other outside
systems are marked `*` and listed in the summary. A procedure whose input needs an id (a job, a source...) is called with
the first one an earlier call returned (list, then get); if there is none yet it is skipped as "needs input". The exit
code is 1 when anything is an `http-error`, `schema-mismatch` or `network-error`. A 401 stops the run and prints the steps
to get a working token.

It is **read-only**: only `GET` procedures are called. Every `POST` is listed as skipped ("not safe"), and the token is only
sent as `Authorization: Bearer`.

## Swarm

Set `AGENT_WORKER_RUNTIME=swarm`. Each worker is a single-replica service (`RestartPolicy: none`, `dnsrr`, tmpfs
only, same hardening as Docker workers), created paused and scaled to 1 on start, removed on cleanup. The
controller must be a swarm manager and attached to the `AGENT_WORKER_NETWORK` overlay (create it with
`docker network create -d overlay --attachable agent-platform-workers`). Workers are pinned to the controller's
node (see limitations). For stacks, mount the Docker socket only into the controller service and keep secrets in
Swarm secrets/env.

## The bot

The platform's GitHub App is presented as a **teammate with a clear name**. You type that name once (Bot page → *Name
your bot*); the platform checks it with GitHub (valid characters, not reserved, not taken) and uses it as the App
name. Everything else is derived from it, never typed:

| What | Value for a bot named `Atlas` |
| --- | --- |
| Tag it | `@atlas` (issue, comment, PR comment) |
| Hand an issue/PR over | label `atlas`; label `atlas-review` asks for triage only. Created automatically in each enabled repository |
| Assign it | link a **machine user** (see below) |

**Assigning:** GitHub does not let anyone assign issues to an App's own bot account (assignees must be real users).
So you may link an ordinary GitHub account (picked from a list of real collaborators, verified against GitHub's API),
and assigning issues or PRs to that account hands the work to the bot. Only people with triage/write access can assign,
so the actor is already trusted. This is optional; tagging and labelling need nothing extra.

Limitations: the bot is created under your **personal account** from the UI (an organization-owned App can be
transferred in GitHub's settings afterwards), and the machine-user link is only as good as GitHub's collaborator
list: if GitHub refuses to list collaborators for a repository the picker simply skips it.

## Web dashboard

`apps/web` is a TanStack Start app (file-based routes, oRPC client, SSE-driven updates), served by
`bun run dev:web`, built by `bun run build`. It requires **Vite 8** (TanStack Start's plugin targets it).

- **Jobs** `/`: live stats, filters, and **Assign work**: pick a platform's repository or project, then a real open
  issue, ticket or PR from it. `/jobs/<id>`: plain-language status and failure reason, live agent output, a readable
  timeline, similar issues, sub-agents started from a picker; it names the ticket and, when different, where the code is.
- **Platforms** `/bot`: one tab per platform (GitHub, Jira...). Create or connect that platform's bot, how to tag/label/assign
  it, link the machine user (GitHub), the places it can work. Installations and repositories update by themselves from the
  platform's webhooks (Refresh is only a fallback). It also shows the App's Setup URL: an App created by an older version
  has none and leaves people on github.com after installing; paste it in the App's settings.
- **Policies** `/repositories`: every repository and project of every platform, **where its code lives** (itself, or a
  repository on another platform), and a policy dialog (roles, PR auto-review, draft PRs, follow-up issues, sub-agents and
  their limit, readable repositories, AI provider, worker size, time limit, concurrency).
- **AI routing** `/routing`: which AI serves which work (see below), with a "Try it" panel.
- **Integrations** `/plugins` (admins): every platform, AI provider and notifier on one page, each with a status in one plain
  word (*Connected as @bot*, *Not connected yet*, *Ready*, *Not ready* with the reason, *Needs setup*, *Off*), a tile per kind
  showing how many are ready, and a sentence saying what that kind is for. A platform links to its setup on the Platforms
  page; providers and notifiers are configured and tested in place. Install and remove plugins here too.
- **Access** `/access` (admins): approve people who tried to sign in, change roles, add collaborators, API tokens.

**Almost no free text:** inputs are toggles, selects, checklists and pickers populated from GitHub or the platform
(repositories, issues, people, roles, providers, sizes, limits). What is typed: the bot's name, the one-time setup code,
plugin settings (an endpoint, an API key, a webhook URL), and four lists written one entry per line: allowed model ids,
allowed/blocked file paths, and (Plugins page) a plugin's URL and checksum. There is no "extra instruction" box: what
the agent is asked comes from the issue and from the mention's own words (see Policies).

Sign-in is **Sign in with GitHub** (see Authentication); the session is an HttpOnly cookie the page never sees.
CORS allows only `WEB_URL` (+ `API_CORS_ORIGINS`). Viewers get a read-only UI (disabled actions, no Access page).

## Policies

A **repository policy** says what the bot may do there; a **project policy** (one per GitHub Project, optional) can only
*narrow* it, or choose a provider/model. When an item belongs to several projects, every overlay applies and the most
restrictive value wins. The same checks gate webhooks, the Assign picker and manual assignment, and the pickers show
why an item is refused.

| Setting | Repository | Project overlay |
| --- | --- | --- |
| Roles, item kinds, triggers (tag / label / assignment), required and blocked labels | ✅ | narrows |
| AI provider and model | ✅ | picks |
| **Allowed providers / models** (the chosen ones must be on the lists) | ✅ | intersects |
| **Allowed / blocked paths** (globs: `docs/`, `*.md`, `src/**/*.ts`); a change outside them is rejected before anything is pushed | ✅ | adds blocked paths |
| Jobs per day, **jobs per month** (rolling 30 days) | ✅ | lowers |
| Draft PR, follow-up issues, sub-agents, comment level | ✅ | narrows |
| **Follow replies** (below) | ✅ (off by default) | can turn off |

A policy naming a provider that is not installed, not enabled, or outside its own allow-list refuses the work up front
with a reason instead of failing after it was queued.

**What the agent is asked.** For a mention, the person's own words (the comment minus the bot's handle, at most
4000 characters, authorized actors only) are added to the prompt as the request. **Follow replies:** when on, a comment
from an authorized person on an issue/PR the bot worked on in the last 14 days (and is not working on now) continues the
work without a new tag. It runs under the same policy and limits, and never comments to refuse.

## Platforms, bindings and AI routing

Three separate questions, three separate answers, so that "all possibilities work":

1. **Where do requests come from?** A *source of work*: GitHub issues and pull requests, Jira tickets. It owns the
   conversation: mentions, labels, assignment, the bot's comments.
2. **Where does the code live?** A *code host*: GitHub, the local git host. It owns clone, push and pull requests.
3. **Which AI does the work?** An *agent provider*: Copilot CLI, Claude Code, Codex CLI, 9router, any OpenAI-compatible API.

**Bindings** answer 1 → 2. A GitHub repository is its own code repository (no binding needed, but you can point it
at another one). A Jira project has no code of its own: under **Policies → Configure → Where the code lives** you pick the
code platform, the repository and the branch pull requests target; the repository must be one the bot can reach. A scope
with no code repository is refused with that reason, visibly (the person who asked is told where they asked).

**AI routing** answers → 3. An ordered list of rules; the first enabled rule whose conditions all fit decides the provider
(and model); with no match the scope's own policy provider is used. Conditions (empty = any): the platform the work comes
from, a pattern over the work scope (`acme/*`, `PROJ`), the code platform, a pattern over the code repository, the kind
of work, issue or pull request, labels. Example: *work from `github`, repository `acme/deployer` → `9router`*. The
policy's allow-lists still apply to the routed provider, and every job records which rule chose its provider.

### Jira

Jira Cloud is a built-in **source of work** (it does not host code). The bot is an ordinary Atlassian account (a service
user with an API token): people `@mention` it in a comment, apply its label, or assign the ticket to it.
**Platforms → Jira → Use an existing bot**: site address, the bot account's e-mail, its API token and a webhook secret you
choose. The credentials are proven with Jira first (`GET /myself`) and stored encrypted in the plugin's own store. Then in
Jira (Settings, System, WebHooks) register `https://<PUBLIC_API_URL>/webhooks/jira?token=<your secret>` for *issue created,
issue updated, comment created*, bind each project to a code repository and enable it under Policies. Deliveries are
authenticated by the `X-Hub-Signature` HMAC when Jira signs, or by the secret in the URL; anything else is refused with
401. Jira has no delivery id, so one is derived from the body: a retried delivery dedupes. The bot answers with one status
comment per job, edited in place (found again after a restart by an invisible-ish marker line), and the pull request on the
code platform says `Refs PROJ-12` with the ticket's address. Per-project policy overlays work on Jira too, keyed by the
project key exactly like the scopes: a project shows up on the **Boards** tab and only narrows what its own tickets may do.
**Not verified against a real Jira Cloud site** (see
Verification status): the REST calls and the webhook shapes follow Atlassian's documentation and are tested against a fake
Jira, including end to end over HTTP.

Limits: Jira has no reactions (👀 is skipped) and no pull requests (the review role does not apply); reviewing a pull
request needs a GitHub code host (it fetches `refs/pull/N/head`).

### GitLab

GitLab (gitlab.com or self-managed) is a built-in platform that is **both** a source of work (issues, merge requests) and a
code host (projects, draft merge requests). The bot is an ordinary GitLab account (a service account is best) with an access
token (`api` scope); it must be Developer or above on the projects it works in. **Platforms → GitLab → Use an existing bot**:
the address, the token, a webhook secret token you generate, and optionally an OAuth application to let people sign in to
the dashboard with GitLab. The token is proven with GitLab first and stored encrypted in the plugin's own store. Then on
GitLab (Settings, Webhooks, per project or per group) register `https://<PUBLIC_API_URL>/webhooks/gitlab` with that secret
token and *Issues events*, *Comments* and *Merge request events*.

Deliveries are authenticated by `X-Gitlab-Token` (constant time, before the body is read). A webhook says who acted, not what
they may do, so the actor's **role in the project is looked up** (Owner, Developer and above, Reporter) and a failed lookup
means "no role", which the policy then refuses. Nested groups (`group/sub/project`) work everywhere. Merge requests are
fetched from `refs/merge-requests/N/head`; the bot's status comment is one note per job, edited in place; reviews are
discussions anchored on the changed lines plus a commit status other tools can require. Limits: a GitLab token cannot be
narrowed per repository (the controller only ever pushes validated changes with it), and there is no Projects v2 equivalent,
so per-board overlays are GitHub and Jira only.

## Platforms and links

**Enabled when needed.** Every platform (GitHub, GitLab, Jira...) starts off. Turn one on from **Platforms** (or just
connect its bot, which turns it on) and only the platforms you use run, receive webhooks and appear in pickers. The
first-run setup code lets you turn on and connect a platform without anyone being signed in. Upgrading: platforms that were
implicitly on before are **off after the upgrade**: re-enable each once, or set `PLATFORMS_ENABLED`.

**Signing in.** The dashboard offers one button per enabled platform that can sign people in (its bot exists and its sign-in
is set up). Accounts are **per platform**: user rows and access requests carry the platform, so the same numeric id or
login on two platforms are two different people (migration `0015`; existing accounts are GitHub accounts). The last
platform people can sign in with cannot be switched off or removed.

**Links** (Configure → Links) say what work from one platform may use on another, under rules: a source (a platform, a
glob over its projects) and a target (a platform, a glob over its repositories or projects) plus what is allowed:

| Allows | Effect |
| --- | --- |
| Read code | the target's repositories may be requested by the agent and are **approved on the spot by the link** (no administrator) |
| Write code | same, for write: pre-approved, and the changes still become their own draft PR/MR, never merged |
| Sub-issues | the agent may create sub-issues in the target (another platform, another project) and start a sub-agent there |
| Notify | the sub-tasks' progress may appear on the parent's thread even though they live on another platform |
| Pickers | the target shows up in the dashboard's pickers for that project |

Links can be narrowed by role, kind of work and labels. Without a link an agent can only use its own project and the
repositories listed there; everything else is a request for an administrator. Link-approved access re-runs the job right
away (at most 4 runs per job: beyond that, links stop deciding and a person does).

**Sub-agents.** With sub-agents enabled on a project, the agent can ask (an `agent-spawn` block) for sub-issues, each handled
by a child job with its own session view. They go to the project itself or, through a `Sub-issues` link, to a project on
another platform (`{"platform":"jira","repository":"PROJ"}`); the prompt lists the linked destinations. The parent's ticket
gets one comment listing the sub-tasks and their progress, edited as they move; a sub-task on another platform only appears
there when a `Notify` link allows it (its ticket may be private, the parent's thread public). A sub-agent cannot start
sub-agents.

**Answering the agent.** When a job waits for an answer, a reply on the platform thread from someone the policy allows is
the answer (the same job runs again), in addition to the dashboard form. A job that waits for an administrator's repository
decision ignores replies.

**Guided questions.** The agent's `request_information` tool can ask a form instead of a list of sentences: `text`,
`textarea`, `single` (radio, select or cards), `multi`, `autocomplete` (optionally with custom values, several values),
`boolean`, `confirm` (approve or decline), `number`, `scale`, `date`, `ranking`, `code`, `info`, and `custom`: an HTML
widget from the agent that posts its answer back (`parent.postMessage({ answer })`). Questions can be grouped in steps
(a wizard with a review), carry an HTML **explanation beside them**, and appear only when an earlier answer matches
(`showIf`). The form model, its lenient parser and its validation live in `packages/api-contracts/modules/agent-jobs/questions.ts`
and are used by both sides: the **API validates every answer against the form the agent really asked** (the browser is
never trusted), renders them as labelled text for the agent's next run, and still accepts a plain-text reply from the thread.
Agent HTML runs in a sandboxed iframe (scripts only: no same origin, no network, no navigation); a widget's answer is accepted
only from that frame and bounded to 4000 characters. Plain string questions keep working unchanged.

**The agent asks for access itself.** A ticket is often about another repository than the one the work started in (a portal
ticket that is really about `admin-api`). The agent is told which repositories it can ask for and calls its `request_access`
tool early (read to look, write to change it). Three outcomes, driven by your rules: (1) a **platform link** already covers
the repository: it is approved instantly and the job runs again with it; (2) the **ticket names a repository a link covers**
(by its full path or distinctive name, never a generic one like `api` or `docs`): it is granted *before the first run*, at the
link's own access level, with no round trip; (3) anything else waits for an administrator on the Approvals page. Whatever the
agent may write in is published as its own draft pull/merge request. A Jira project's rule is a link from that project (source)
to the code repositories (target) with *Write code*.

**The session.** Beyond the transcript the session records token usage (built-in agent; cumulative per turn), what changed
file by file per repository, repository access decisions and the sub-agents' own sessions.

## Project workspace and permissions

A **project** is a work scope: a Jira project, a GitLab or GitHub repository. Under **Projects** each one has:

- a **primary code repository** (its code binding, or itself when its platform hosts code): the agent's `/workspace`;
- **instructions** the agent reads first: how the project works, where each kind of change goes ("the API is in `acme/api`,
  shared types in `acme/types` (read-only), never touch `infra/`");
- **repositories** the agent may use besides the primary one, each **read** (a reference copy under `.scope/`, never
  modified) or **write** (a real checkout under `.repos/`; its changes become **their own draft PR/MR on that repository's
  own platform**), with a purpose sentence. They may live on a different code platform than the primary one;
- a switch letting the agent **request access** to more.

The agent can touch nothing else: every path is checked when the result is collected (`.scope/` and `.repos/` of the main
diff are protected, each write repository is diffed on its own, applied to a clean checkout of its recorded base and
validated like the main one; CI files such as `.github/workflows/` and `.gitlab-ci.yml` are protected).

**Asking for more.** If the task needs a repository it was not given, the agent ends its answer with an `agent-access`
block (provider independent; the prompt explains it). The controller treats it as untrusted data (strict schema, at most
five requests, no path tricks, only connected code platforms), parks the job in *waiting for input* with no container, and
tells the requester where they asked. An administrator decides on the **Approvals** page or the job page: *approve for this
job*, *approve for the project* (adds it to the project permanently) or *deny*. When the last pending request of a job is
decided the same job is queued again and the next run seeds the granted checkouts; a denial is passed to the agent with
the instruction to explain what could not be done. A parked job no longer counts against its repository's concurrency
budget, and a controller restart no longer fails it.

**Harness per project.** Several harness plugins may be enabled; a project picks one (default: an enabled harness an operator
added, else the built-in one). The harness receives the job's platforms, scope, role, instructions and repositories.

## Plugins

Everything the platform talks to is a plugin behind a small contract in `packages/plugin-sdk` (SDK version 2):

| Kind | What it is | Built in |
| --- | --- | --- |
| `platform` | an account the bot has somewhere. It declares what it **provides**: `work-source` (tickets, issues, comments, webhooks, people, labels) and/or `code-host` (repositories, clone, push, pull requests). Onboarding, identity and browser routes belong to the platform. | GitHub (both), **Jira** (work-source), a local git host (both; dev/E2E) |
| `agent-provider` | which model does the work | Copilot CLI, Claude Code, Codex CLI, **9router**, any OpenAI-compatible API |
| `notifier` | tells somebody about job events | **Webhook** (signed JSON, Slack, Discord) |
| `harness` | the system prompt an agent job runs under | **Default engineer** (editable; several may be enabled, each project picks one) |

The core never imports a concrete plugin: it asks the registry for "the work source with this id", "the code host with this
id", "the provider with this id", "every enabled notifier". A platform's manifest says what it provides, and
`definePlatform` / the registry refuse one whose facets (`workSource`, `codeHost`) do not match, at load time. There is **no
primary platform**: platforms start **off** and are enabled when needed (a switch on the Platforms page, or implicitly by
connecting a bot; `PLATFORMS_ENABLED=github,jira` starts the named ones on for scripted and Docker setups; a stored choice
always wins). Every piece of work and code names its own platform, and platforms are interconnected by **links** (below).
Settings are declared
in each plugin's manifest and rendered by the dashboard
(secrets are encrypted and write-only). A notifier receives `job.queued | running | succeeded | failed | cancelled | refused`
notices in the background (5 s cut-off, failures logged and isolated).

How a plugin owns its own details instead of the core special-casing it:

| Concern | Declared by | Core does |
| --- | --- | --- |
| Provider renamed or stored under a host-specific id | `manifest.aliases` | `PluginRegistry.resolveProviderId` — two providers claiming one alias is refused at registration |
| Webhook registration quirks (a secret in the URL, signatures) | `HostStatus.webhookHint` | the dashboard prints it verbatim |
| Who signs people in | `signIn` facet | `/auth/login` + `/auth/callback` redirect through whichever platform provides it; `/auth/status` reports its name |
| Review publishing (inline comments, required check) | `CodeGateway.review` | falls back to a comment when the host has no review API |

Sign-in routes are platform-neutral: `/auth/login` and `/auth/callback`, with `/auth/github/login` and `/auth/github/callback`
kept as aliases because Apps created earlier registered them as callback URLs.

**Third-party plugins** are a single ES module that default-exports a plugin (`definePlatform`, `defineNotifier`,
`defineAgentProvider`, `defineHarness`), loaded from `PLUGINS_DIR/<name>/index.mjs` at start-up. Plugins built for SDK 1 are refused with
the field named. A plugin is code that runs inside the
controller with its privileges, so only install code you trust. With `PLUGINS_INSTALL_ENABLED=true` (and `PLUGINS_DIR`)
an administrator can also install and remove plugins on the Plugins page: https only, at most 2 MB, and the SHA-256 the
administrator enters must match the downloaded file *before* it is executed. A new plugin starts **disabled**.

**Writing plugins:**
- Full guide (kinds, lifecycle, security model, knowledge and extension plugins, installing, testing, troubleshooting): [`docs/PLUGINS.md`](docs/PLUGINS.md)
- Example harness: [`examples/plugins/harness-reviewer`](examples/plugins/harness-reviewer)
- Example knowledge, index mode (local `.md` folder): [`examples/plugins/knowledge-markdown-folder`](examples/plugins/knowledge-markdown-folder)
- Example knowledge, live mode (JSON wiki search): [`examples/plugins/knowledge-http-wiki`](examples/plugins/knowledge-http-wiki)
- Example extension (tool, panel, events, prompt context, network): [`examples/plugins/extension-deploy-notes`](examples/plugins/extension-deploy-notes)

## GitHub App Manifest flow

**Bot → Create bot on GitHub** → manifest (posted with `?state=`, which GitHub echoes back) → GitHub redirects to
`GET /agent-github/manifest/callback?code&state` → the code is exchanged via
`POST /app-manifests/{code}/conversions` and the app id / private key / webhook secret are stored
**AES-256-GCM encrypted** (`AGENT_ENCRYPTION_KEY`). Install the app, then `POST /agent-github/sync`.
**No public address (local development).** GitHub refuses to create an App whose webhook points at `localhost` or a
private address ("Hook url is not supported because it isn't reachable over the public Internet"). So the manifest
only declares a webhook when `PUBLIC_API_URL` is a public address; otherwise the App is created **without one** and the
Bot page says so: mentions, labels, assignments and comments cannot be delivered until `PUBLIC_API_URL` is a tunnel or
domain GitHub can reach (then restart; the webhook URL is re-pointed on start-up, and for an App created without a
webhook you must also tick *Active* and subscribe the events in the App's settings).

**Use a bot that already exists.** Instead of creating an App, **Platforms → Use an existing bot** (one of two choice cards that say what each option does) opens a short path. It connects one you made by
hand, in another deployment, or before a database reset, as numbered steps that the platform plugin declares (GitHub: *Pick the App*, *Give it a private key*, *Extras*; Jira: *The bot's Jira account*, *Authenticate Jira's webhook*): App ID, private key (.pem file: choose it or drop it on the box, it
is read in the browser and never shown back) and, optionally, the OAuth client id/secret (for sign-in and speaking as an
account). **Find your App** takes a name or any GitHub page address of the App and fills in the App ID and the owner when
GitHub shows the App publicly. A *private* App (the default for Apps created here) is invisible to lookups, which is reported
plainly with a link to its settings page. The webhook secret is **optional**: left empty, the platform creates one, stores it
encrypted and sets it on the App itself (`PATCH /app/hook/config`), so nobody needs to know the old one; if GitHub refuses
(an App with no webhook) the connection still works and the secret is shown once so it can be set by hand. The dashboard first lists what to set on the App (webhook URL, permissions,
events, setup and callback URLs). The credentials are verified with `GET /app` *before* anything is stored; an App id
that doesn't match the key, a rejected key or a malformed key is refused with a reason. After connecting, the platform
points the App's webhook at itself when it has a public https address, syncs the installations the App already has, and
lists what is still missing (permissions, events, webhook) as warnings. Connecting also ends first-run setup access and records the
App's owner as administrator, like the creation flow. Any platform plugin can offer this through the
SDK's optional `connect` capability.

**Replacing the credentials** of the connected bot (lost, leaked, expired, or the database was reset): **Platforms → Replace credentials**.
GitHub has **no API to generate or rotate a private key and none to list the Apps an account owns**, so the one click
"Generate a private key" on the App's settings page (the dialog links straight to it, personal or organization) cannot be done
for you. The downloaded `.pem` is then uploaded in the dialog: it is proven for *this* App with `GET /app` before the key in use
is touched (a wrong file, or another App's key, changes nothing), then the installations are re-read with it as a proof it
works. Delete the old key on the same GitHub page afterwards. Client secrets are likewise generated on GitHub only.
Jira offers the same flow for its API token (and, optionally, a new webhook secret): the token is proven with `GET /myself`
before the stored one is replaced, and the dialog says to update the webhook address when the secret changes.

The controller mints per-repository installation tokens with least privilege (read-only for clones, write only
for the publication step). The App also honours `GITHUB_API_BASE` (GitHub Enterprise). **Not yet exercised against github.com.**

## SSE

`/agent-events/stream` (all jobs) and `/agent-jobs/events/stream?jobId=` (one job). Frames carry `id: <seq>`, so a
native `EventSource` resumes via `Last-Event-ID` (or `?afterSeq=`); the backlog is paged and live events are
buffered before it is read, so nothing is lost or duplicated. Streamed agent text is coalesced (≈300 ms / 1.5 KB
per event) and redacted.

## Configuration

`apps/api/src/config/env/env.ts` is authoritative; `.env.example` lists every key. Notable additions:
`AGENT_PROVIDER` (default `copilotcli`), `AGENT_PROVIDER_GITHUB_TOKEN`, `AGENT_WORKER_ENV_ALLOWLIST`,
`AGENT_MAX_PATCH_BYTES`, `AGENT_MAX_FILE_BYTES`, `AGENT_REPOSITORY_GATEWAY` (`github` | `local`),
`AGENT_LOCAL_GIT_ROOT`, `AGENT_INSTANCE_ID`, `API_CORS_ORIGINS`, `PUBLIC_API_URL`, `AUTH_BASE_URL`, `AUTH_SETUP_CODE`, `AUTH_ADMIN_LOGINS`,
`AUTH_ALLOWED_LOGINS` (legacy spellings `AUTH_ADMIN_GITHUB_LOGINS` / `AUTH_ALLOWED_GITHUB_LOGINS` still work), `AUTH_SESSION_TTL_HOURS`. `AGENT_MODEL_PRICES` and `AGENT_PRICE_CURRENCY` (cost estimates, see *Cost estimate*). `API_ADMIN_TOKEN` no longer exists.


preview-smoke 1795880962452


preview-smoke 1795881105199


preview-smoke 1795881244740


preview-smoke 1795881300767


preview branch probe 1795882292974


branch probe 1795882383590


probe 1795882480709


probe 1795882575203


rebuild probe 1795889720337


block probe 1795889950755


preview dispatch probe 1795890143416


system trigger probe 1795893315544


preview host probe 1795896357700


preview row probe 1795896564111


zone probe 1795896759668


zone host probe 1795896963028
