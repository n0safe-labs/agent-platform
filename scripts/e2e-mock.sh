#!/usr/bin/env bash
# End-to-end check of the REAL Docker pipeline with a deterministic mock agent host.
#
# Real: Docker provisioning + hardening, checkout seeding through the engine API, AHP over
# WebSocket, result collection via `exec`, controller-side validation, branch push, cleanup.
# Mocked: only the model (docker/mock-agent-host) and the code host (local bare repos).
# Needs no model credentials, GitHub access or production secrets, so it is safe for CI.
#
#   bash scripts/e2e-mock.sh          # run
#   KEEP=1 bash scripts/e2e-mock.sh   # leave the stack running for inspection
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT="agent-e2e"
API_PORT="${E2E_API_PORT:-3105}"
DB_PORT="${E2E_DB_PORT:-5532}"
NETWORK="agent-e2e-workers"
VOLUME="agent-e2e-gitroot"
TOKEN=""   # minted through the CLI once the stack is up (there is no shared admin token any more)
OVERRIDE="$(mktemp)"
FAILED=0

pass() { echo "  ok   $*"; }
fail() { echo "  FAIL $*"; FAILED=1; }
compose() { docker compose -p "$PROJECT" -f docker-compose.yml -f "$OVERRIDE" "$@"; }
# Run git inside a throwaway container against the shared volume (no host paths, no host root-owned files).
gitbox() { docker run --rm --user 0 -v "$VOLUME:/gitroot" --entrypoint sh agent-platform-worker:mock -c "$1"; }
api() { curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; }
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }

cleanup() {
    if [ "${KEEP:-0}" = "1" ]; then echo "KEEP=1: stack left running (project $PROJECT, API :$API_PORT)"; else
        compose down -v --remove-orphans >/dev/null 2>&1 || true
        docker volume rm "$VOLUME" >/dev/null 2>&1 || true
    fi
    rm -f "$OVERRIDE"
}
trap cleanup EXIT

echo "== build images"
docker build -q -f docker/mock-agent-host/Dockerfile -t agent-platform-worker:mock docker/mock-agent-host >/dev/null

echo "== seed local git host (acme/app)"
docker volume rm "$VOLUME" >/dev/null 2>&1 || true
docker volume create "$VOLUME" >/dev/null
gitbox 'set -e; mkdir -p /gitroot/acme /tmp/w && cd /tmp/w && git init -q -b main . \
  && printf "def add(a, b):\n    return a - b\n" > calc.py && git add -A \
  && git -c user.name=t -c user.email=t@t commit -qm init && git clone -q --bare . /gitroot/acme/app.git'

cat > "$OVERRIDE" <<YAML
services:
  db:
    ports: !override
      - "127.0.0.1:${DB_PORT}:5432"
  api:
    ports: !override
      - "127.0.0.1:${API_PORT}:3005"
    environment:
      GITHUB_WEBHOOK_SECRET: "e2e-webhook-secret"
      AGENT_ENABLED: "true"
      AGENT_INSTANCE_ID: e2e
      AGENT_WORKER_RUNTIME: docker
      AGENT_WORKER_IMAGE: agent-platform-worker:mock
      AGENT_WORKER_NETWORK: ${NETWORK}
      AGENT_REPOSITORY_GATEWAY: local
      AGENT_LOCAL_GIT_ROOT: /gitroot
      AGENT_JOB_TIMEOUT_SECONDS: "120"
    volumes:
      - ${VOLUME}:/gitroot
volumes:
  ${VOLUME}:
    external: true
networks:
  workers:
    name: ${NETWORK}
YAML

echo "== start stack"
compose up -d --build api >/dev/null
for _ in $(seq 1 90); do curl -sf "localhost:${API_PORT}/health" >/dev/null 2>&1 && break; sleep 1; done
curl -sf "localhost:${API_PORT}/health" >/dev/null || { echo "API did not become healthy"; compose logs api | tail -30; exit 1; }
BASE="localhost:${API_PORT}"
# Auth: no shared admin token. Mint a short-lived API token with the operator CLI (shell access = trust).
TOKEN=$(compose exec -T api bun run --cwd apps/api cli mint-token e2e-script admin 1 | tail -1)
case "$TOKEN" in apt_*) ;; *) echo "could not mint an API token"; exit 1 ;; esac
UNAUTH=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/agent-jobs/list")
[ "$UNAUTH" = "401" ] && pass "API refuses unauthenticated requests (401)" || fail "unauthenticated request got $UNAUTH"
api -X POST -d '{"repositoryFullName":"acme/app","enabled":true,"agentProvider":"copilotcli"}' "$BASE/agent-jobs/repositories/upsert" >/dev/null

run_job() { # key title -> prints job id once terminal
    local id
    id=$(api -X POST -d "{\"repositoryFullName\":\"acme/app\",\"issueNumber\":$3,\"issueTitle\":\"$2\",\"idempotencyKey\":\"$1\"}" "$BASE/agent-jobs/create" | json 'd["job"]["id"]')
    for _ in $(seq 1 120); do
        state=$(api "$BASE/agent-jobs/get?jobId=$id" | json 'd["job"]["state"]')
        case "$state" in SUCCEEDED|FAILED|CANCELLED|TIMED_OUT) break ;; esac
        sleep 2
    done
    echo "$id"
}
field() { api "$BASE/agent-jobs/get?jobId=$1" | json "d['job'].get('$2')"; }
heads() { gitbox 'git -C /gitroot/acme/app.git for-each-ref --format="%(refname:short)" refs/heads'; }

echo "== job 1: normal fix (must publish a branch, never merge)"
MAIN_BEFORE=$(gitbox 'git -C /gitroot/acme/app.git rev-parse main')
J1=$(run_job ok-1 "add() subtracts" 1)
[ "$(field "$J1" state)" = "SUCCEEDED" ] && pass "job SUCCEEDED" || fail "job state $(field "$J1" state): $(field "$J1" failureMessage)"
BRANCH="agent/issue-1/$J1"
heads | grep -qx "$BRANCH" && pass "branch $BRANCH pushed" || fail "branch missing"
[ "$(gitbox 'git -C /gitroot/acme/app.git rev-parse main')" = "$MAIN_BEFORE" ] && pass "main untouched (no auto-merge)" || fail "main moved!"
gitbox "git -C /gitroot/acme/app.git show $BRANCH:calc.py" | grep -q "a + b" && pass "fix present on branch" || fail "fix not on branch"
[ "$(field "$J1" pullRequestUrl)" != "None" ] && pass "draft PR recorded" || fail "no PR"

echo "== job 2: hostile result (symlink + CI workflow) must be rejected"
J2=$(run_job evil-1 "MOCK-EVIL result" 2)
[ "$(field "$J2" state)" = "FAILED" ] && [ "$(field "$J2" failureKind)" = "artifact_rejected" ] && pass "rejected as artifact_rejected" || fail "state=$(field "$J2" state) kind=$(field "$J2" failureKind)"
heads | grep -q "issue-2" && fail "hostile branch was pushed!" || pass "nothing pushed"

echo "== job 3: no-op result"
J3=$(run_job noop-1 "MOCK-NOOP result" 3)
[ "$(field "$J3" state)" = "SUCCEEDED" ] && pass "succeeds without publishing" || fail "state $(field "$J3" state)"
heads | grep -q "issue-3" && fail "branch for a no-op job" || pass "no branch for a no-op"

echo "== hygiene"
sleep 5
LEFT=$(docker ps -a --filter label=agent-platform.instance=e2e --format '{{.Names}}' | wc -l)
[ "$LEFT" = "0" ] && pass "no worker containers left behind" || fail "$LEFT worker container(s) left"
[ "$(compose logs api 2>&1 | grep -c 'tkn=')" = "0" ] && pass "no connection token in controller logs" || fail "tkn= found in controller logs"
EVENTS=$(api "$BASE/agent-jobs/events?jobId=$J1&limit=500")
echo "$EVENTS" | grep -qE 'tkn=[^[]|ghp_|-----BEGIN' && fail "secret-shaped text in events" || pass "no secret-shaped text in events"
for t in job.queued workspace.seeded agent.session.ready job.succeeded job.cleaned; do
    echo "$EVENTS" | grep -q "\"$t\"" && pass "event $t" || fail "missing event $t"
done

echo
if [ "$FAILED" = "0" ]; then echo "E2E (mock host, real Docker): ALL CHECKS PASSED"; else echo "E2E (mock host, real Docker): FAILURES"; exit 1; fi
