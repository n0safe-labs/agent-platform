# Agent Platform SDK and CLI

`@agent-platform/agent-sdk` is a dependency-free TypeScript client for the Agent Platform HTTP API. It talks to the
same oRPC OpenAPI routes the dashboard uses, and it adds an SSE subscriber with reconnect and abort handling.

The CLI in `apps/api/scripts/agent-cli.ts` wraps the SDK for scripts and CI.

## Install and import

The package lives in this repository and is consumed as source (no build step):

```ts
import { AgentSdk } from '@agent-platform/agent-sdk';

const sdk = new AgentSdk({
  baseUrl: 'http://localhost:9005',
  token: process.env.AGENT_API_TOKEN,
});
```

Inside this monorepo, a new package can reference it with `"@agent-platform/agent-sdk": "workspace:*"`. Existing
packages that are not edited can also import it by relative path:

```ts
import { AgentSdk } from '../../../packages/agent-sdk/src/index';
```

The SDK uses only `fetch`, `AbortController`, `TextDecoder` and `ReadableStream`. It has no runtime dependencies and
no Node-only imports, so it works in Bun, Node 22+, Deno and browsers.

## Authentication

There are two modes.

### Bearer token (scripts and CI)

Create an API token in **Access → API tokens** (admin or viewer), or from a shell:

```bash
docker compose exec -T api bun run --cwd apps/api cli mint-token ci admin 30 | tail -1
```

Then pass it to the SDK:

```ts
const sdk = new AgentSdk({
  baseUrl: 'https://agent.example.com',
  token: process.env.AGENT_API_TOKEN,
});
```

The request carries `Authorization: Bearer apt_…`. Tokens are never put in the URL and are rejected there by the
API.

### Session cookie

For server-rendered tooling that already holds a session cookie:

```ts
const sdk = new AgentSdk({
  baseUrl: 'https://agent.example.com',
  cookie: 'ap_session=…',
});
```

For a browser with the HttpOnly session cookie, omit `token`/`cookie` and set `credentials: 'include'`:

```ts
const sdk = new AgentSdk({
  baseUrl: 'https://agent.example.com',
  credentials: 'include',
});
```

`token` wins when both `token` and `cookie` are set. The viewer role can read but every non-GET call is refused.

## SDK quick start

### Jobs

```ts
import { AgentSdk } from '@agent-platform/agent-sdk';

const sdk = new AgentSdk({ baseUrl: 'http://localhost:9005', token: process.env.AGENT_API_TOKEN });

const page = await sdk.jobs.list({ state: 'RUNNING', limit: 20 });
const { job } = await sdk.jobs.get(page.jobs[0]!.id);

const created = await sdk.jobs.create({
  repositoryFullName: 'acme/app',
  issueNumber: 42,
  prompt: 'Fix the checkout race and add a regression test.',
  role: 'issue_solver',
  priority: 20,
  idempotencyKey: 'ci-2026-11-14-checkout',
});

await sdk.jobs.steer(created.job.id, 'Keep the public API unchanged.', 'note');
await sdk.jobs.pause(created.job.id, 'freeze during deploy');
await sdk.jobs.resume(created.job.id);
await sdk.jobs.setPriority(created.job.id, 50);
await sdk.jobs.cancel(created.job.id, 'superseded');

const retried = await sdk.jobs.retry(created.job.id, { note: 'Use the other API this time.' });
const replayed = await sdk.jobs.replay(created.job.id, 'Run once more against main.');
const { checkpoints } = await sdk.jobs.checkpoints(created.job.id);
```

`retry` retries an eligible finished job; `replay` starts a new job from the same task and policy (it does not restore
the old filesystem). `setPriority` accepts `-1000..1000`, higher first.

### Documents

```ts
const { documents } = await sdk.documents.list({ kind: 'harness', scope: 'global' });

await sdk.documents.put({
  kind: 'harness',
  scope: 'global',
  key: 'default',
  data: { model: 'gpt-5', maxSteps: 40 },
});

const { document } = await sdk.documents.get({ kind: 'harness', scope: 'global', key: 'default' });
const history = await sdk.documents.versions({ kind: 'harness', scope: 'global', key: 'default' });
await sdk.documents.remove({ kind: 'harness', scope: 'global', key: 'default' });
```

Every `put` creates a new immutable version. Omitting `scope` uses the server default (`global`).

### Assistant

```ts
const thread = await sdk.assistant.send({ text: 'review the latest PR of acme/app', scope: 'github:acme/app' });
const conversationId = thread.conversation.id;

const current = await sdk.assistant.messages(conversationId);
const { hits } = await sdk.assistant.search('checkout race');
const branch = await sdk.assistant.branch(current.messages[0]!.id, 'side investigation');
const share = await sdk.assistant.exportShare(conversationId, true);
const conversations = await sdk.assistant.conversations();
```

`send` returns immediately; the assistant continues in the background. Poll `messages` until
`conversation.busy` is false, or use `assistant watch` in the CLI.

### Raw HTTP

Every method accepts an optional `AbortSignal` as its last argument:

```ts
const controller = new AbortController();
const page = await sdk.jobs.list({ limit: 50 }, controller.signal);
controller.abort();
```

Inject a fetch implementation for tests or a custom runtime:

```ts
const sdk = new AgentSdk({
  baseUrl: 'http://localhost:9005',
  token: 'test-token',
  fetch: async (input, init) => {
    return new Response(JSON.stringify({ jobs: [], total: 0, limit: 20, offset: 0, hasMore: false }));
  },
});
```

## SSE behavior

Subscribe to a job's event stream:

```ts
const controller = new AbortController();

await sdk.subscribeJobEvents(jobId, {
  afterSeq: 120,
  signal: controller.signal,
  onEvent: (event) => {
    console.log(event.seq, event.type, event.message);
  },
  onOpen: () => console.log('connected'),
  onError: (error, attempt) => console.warn(`reconnect ${attempt}: ${error.message}`),
});
```

What the subscriber does:

- Calls `GET /agent-jobs/events/stream?jobId=<id>&afterSeq=<n>`.
- Parses standard SSE frames (`event:`, `data:`, `id:`, `retry:`); multi-line `data:` is joined with `\n`.
  Comments such as the server's `: ping` keep-alives are ignored.
- Tracks the last `id:` and sends it as `Last-Event-ID` after a drop. The server also accepts `afterSeq` on the
  first connection; the explicit `afterSeq` wins.
- Reconnects with exponential backoff (`initialDelayMs`, default 500 ms; `maxDelayMs`, default 15 s).
- Stops and throws on non-retryable HTTP statuses: any 4xx except 408 and 429. Retries 408, 429, 500, 502, 503 and
  504, plus network failures.
- Resolves normally when the caller aborts. Pass `reconnect: false` to stop after the first connection, and
  `maxAttempts` to cap consecutive failed reconnects.
- Ignores frames whose event name is not `job-event`/`message`. Malformed JSON is reported through `onError` and
  skipped; one bad frame does not kill the stream.

The server replays the backlog before live events and enforces a strictly increasing `seq`, so reconnecting with the
last id gives no gaps and no duplicates.

## Errors

```ts
import { AgentApiError } from '@agent-platform/agent-sdk';

try {
  await sdk.jobs.get('not-a-uuid');
} catch (error) {
  if (error instanceof AgentApiError) {
    console.error(error.status);    // 400
    console.error(error.code);      // BAD_REQUEST, NOT_FOUND, FORBIDDEN, ...
    console.error(error.message);   // server message, safe to show
    console.error(error.requestId); // from x-request-id / request-id / x-correlation-id, when sent
    console.error(error.body);      // parsed JSON body or the raw text
    console.error(error.describe()); // "400 BAD_REQUEST: … (request id …)"
  }
}
```

The API's error body is `{ defined, code, status, message, data? }`. The client falls back to `HTTP_<status>` when no
code is present, and keeps a non-JSON body as the message (a proxy or crash may return HTML).

Network failures and DNS errors are not `AgentApiError`; they propagate as the runtime's `TypeError`/`Error`.

CLI exit codes:

| Code | Meaning |
| --- | --- |
| `0` | success |
| `1` | request, network or runtime failure |
| `2` | usage error (unknown flag, missing argument, bad JSON file) |
| `3` | authentication/authorization failure (`401`/`403`) |

## CLI

Run it with Bun; no install is needed inside the repo:

```bash
bun apps/api/scripts/agent-cli.ts --help
```

Environment: `AGENT_API_URL` (default `http://localhost:9005`) and `AGENT_API_TOKEN`. `SMOKE_API_URL` and
`SMOKE_TOKEN` are accepted as fallbacks. Flags override the environment: `--base URL`, `--token TOKEN`, `--json`.

### Jobs

```bash
bun apps/api/scripts/agent-cli.ts jobs list --state RUNNING --limit 20
bun apps/api/scripts/agent-cli.ts jobs get <jobId> --json
bun apps/api/scripts/agent-cli.ts jobs create --file job.json
bun apps/api/scripts/agent-cli.ts jobs watch <jobId> --after 120
bun apps/api/scripts/agent-cli.ts jobs steer <jobId> --text "keep the API stable"
bun apps/api/scripts/agent-cli.ts jobs pause <jobId> --reason maintenance
bun apps/api/scripts/agent-cli.ts jobs resume <jobId>
bun apps/api/scripts/agent-cli.ts jobs priority <jobId> 50
bun apps/api/scripts/agent-cli.ts jobs replay <jobId> --note "against main"
```

`jobs create --file` accepts a JSON object with the same fields as `POST /agent-jobs/create`
(`repositoryFullName`, `issueNumber`, and optionally `prompt`, `role`, `priority`, `idempotencyKey`, …). Use `-` to
read it from stdin.

`jobs watch` prints one line per event and reconnects automatically. With `--json` it prints NDJSON, one event per
line, so it can be piped into `jq`. Ctrl+C stops cleanly.

### Documents

```bash
bun apps/api/scripts/agent-cli.ts docs list --kind harness
bun apps/api/scripts/agent-cli.ts docs get --kind harness --key default
bun apps/api/scripts/agent-cli.ts docs put --kind harness --key default --file doc.json
bun apps/api/scripts/agent-cli.ts docs versions --kind harness --key default
bun apps/api/scripts/agent-cli.ts docs remove --kind harness --key default
```

`--scope` is optional and defaults to `global` on the server. `--file -` reads the document body from stdin.

### Assistant

```bash
bun apps/api/scripts/agent-cli.ts assistant send "review acme/app#42" --scope github:acme/app
bun apps/api/scripts/agent-cli.ts assistant watch <conversationId> --interval 1500
bun apps/api/scripts/agent-cli.ts assistant branch <messageId> --title "side quest"
```

`assistant watch` polls the conversation and prints new messages until `busy` becomes false. Ctrl+C stops it.

## CI usage

Keep the token in the CI secret store and export it as `AGENT_API_TOKEN`. Do not put it on the command line, where it
can leak into process listings and logs.

```bash
#!/usr/bin/env bash
set -euo pipefail

: "${AGENT_API_TOKEN:?missing AGENT_API_TOKEN}"
export AGENT_API_URL="${AGENT_API_URL:-https://agent.example.com}"

# Create a job from a reviewed payload and capture its id.
job_id=$(
  bun apps/api/scripts/agent-cli.ts jobs create --file .ci/job.json --json |
    jq -r '.job.id'
)

# Wait for it to finish by following the event stream, with a hard timeout.
timeout 3600 bun apps/api/scripts/agent-cli.ts jobs watch "$job_id" --json > job-events.ndjson || true

# Read the final state and fail the build unless it succeeded.
state=$(
  bun apps/api/scripts/agent-cli.ts jobs get "$job_id" --json |
    jq -r '.job.state'
)

case "$state" in
  SUCCEEDED) exit 0 ;;
  *) echo "agent job $job_id finished as $state" >&2; exit 1 ;;
esac
```

Notes:

- Use `--json` for anything parsed by a machine. Human output is intentionally terse and not a stable interface.
- Give `create` an `idempotencyKey` so a retried CI step does not create a second job.
- `timeout` makes a hung watch fail the step; `jobs get` is the source of truth for the final state.
- Exit code `3` means the token is missing, revoked, expired or lacks permission. Exit code `2` is a typo in the
  workflow, not a platform failure.

## Local development

Start the API (port `9005` by default) and mint a token:

```bash
cd apps/api && AGENT_ENABLED=true AGENT_WORKER_RUNTIME=fake bun run dev
# in another shell, from the repository root:
docker compose exec -T api bun run --cwd apps/api cli mint-token me admin 1 | tail -1
export AGENT_API_TOKEN=apt_...
```

Then:

```bash
bun apps/api/scripts/agent-cli.ts jobs list
bun apps/api/scripts/agent-cli.ts docs list
```

Type-check and test the SDK from its own folder:

```bash
cd packages/agent-sdk
bunx tsc --noEmit
bun test
```

The unit tests are network-free. They cover URL and query building, error parsing, SSE frame parsing including split
chunks and CRLF, reconnect/`Last-Event-ID`, abort, and CLI argument parsing. Fetch is injected through
`new AgentSdk({ fetch })` / `subscribeSse({ fetch })`.

## Limitations

- The client covers the jobs, documents and assistant routes listed here, not every contract in the monorepo.
- Types describe the stable fields and keep an index signature for forward compatibility; they are not generated from
  the contract schemas, so a server-side rename is caught at runtime, not compile time.
- SSE is job events only. Platform events (`/platform-events/stream`) are not wrapped yet.
- `assistant watch` is polling, not SSE; the API exposes no streaming route for assistant messages.
- The CLI has no interactive prompt and no local caching. It is designed for scripts.
