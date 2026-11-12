#!/usr/bin/env bash
# End-to-end check of the NATIVE agent with a scripted OpenAI-compatible API standing in for 9router.
#
# Real: the 9router provider plugin (models, readiness, key delivery over AHP), the native agent and its tools inside
# a real hardened Docker worker, controller-side validation and branch push, policy enforcement.
# Mocked: only the model API (scripts/mock-openai.mjs) and the code host (local bare repos).
# Needs no model credentials or GitHub access, so it is safe for CI.
#
#   bash scripts/e2e-native.sh          # run
#   KEEP=1 bash scripts/e2e-native.sh   # leave the stack running for inspection
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT="agent-e2e-native"
API_PORT="${E2E_API_PORT:-3405}"
DB_PORT="${E2E_DB_PORT:-5832}"
MODEL_PORT="${E2E_MODEL_PORT:-4300}"
NETWORK="agent-e2e-native-workers"
VOLUME="agent-e2e-native-gitroot"
KEY="e2e-router-key-$(date +%s)"
TOKEN=""
OVERRIDE="$(mktemp)"
FAILED=0

pass() { echo "  ok   $*"; }
fail() { echo "  FAIL $*"; FAILED=1; }
compose() { docker compose -p "$PROJECT" -f docker-compose.yml -f "$OVERRIDE" "$@"; }
gitbox() { docker run --rm --user 0 -v "$VOLUME:/gitroot" --entrypoint sh agent-platform-worker:native -c "$1"; }
api() { curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; }
status() { curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; }
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }

cleanup() {
    if [ "${KEEP:-0}" = "1" ]; then echo "KEEP=1: stack left running (project $PROJECT, API :$API_PORT)"; else
        compose down -v --remove-orphans >/dev/null 2>&1 || true
        docker volume rm "$VOLUME" >/dev/null 2>&1 || true
    fi
    rm -f "$OVERRIDE"
}
trap cleanup EXIT

echo "== build the native worker image"
docker build -q -f docker/native-agent/Dockerfile -t agent-platform-worker:native docker/native-agent >/dev/null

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
  mockmodel:
    image: node:22-alpine
    command: node /mock.mjs
    environment:
      PORT: "4300"
      REQUIRED_KEY: "${KEY}"
    volumes:
      - ./scripts/mock-openai.mjs:/mock.mjs:ro
    ports:
      - "127.0.0.1:${MODEL_PORT}:4300"
    networks:
      - workers
  api:
    ports: !override
      - "127.0.0.1:${API_PORT}:3005"
    depends_on:
      mockmodel:
        condition: service_started
      db:
        condition: service_healthy
    environment:
      AGENT_ENABLED: "true"
      AGENT_INSTANCE_ID: e2e-native
      AGENT_WORKER_RUNTIME: docker
      AGENT_WORKER_IMAGE_NATIVE: agent-platform-worker:native
      AGENT_WORKER_NETWORK: ${NETWORK}
      AGENT_REPOSITORY_GATEWAY: local
      AGENT_LOCAL_GIT_ROOT: /gitroot
      AGENT_JOB_TIMEOUT_SECONDS: "180"
      NINE_ROUTER_BASE_URL: "http://mockmodel:4300/v1"
      NINE_ROUTER_API_KEY: "${KEY}"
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
TOKEN=$(compose exec -T api bun run --cwd apps/api cli mint-token e2e-script admin 1 | tail -1)
case "$TOKEN" in apt_*) ;; *) echo "could not mint an API token"; exit 1 ;; esac

echo "== the 9router provider plugin"
PROVIDERS=$(api "$BASE/plugins-admin/providers")
echo "$PROVIDERS" | json "[p for p in d['providers'] if p['id']=='9router'][0]['ready']" | grep -qx True && pass "9router is ready (reached /v1/models with the key)" || fail "9router not ready: $PROVIDERS"
api "$BASE/plugins-admin/models?pluginId=9router" | grep -q '"e2e-combo"' && pass "its models come from the API" || fail "models missing"
LISTED=$(api "$BASE/plugins-admin/list")
echo "$LISTED" | grep -q "$KEY" && fail "the API key leaked into the plugin list" || pass "the API key is never returned by the plugin list"
[ "$(status -X POST -d '{"repositoryFullName":"acme/app","enabled":true,"agentProvider":"nope"}' "$BASE/agent-jobs/repositories/upsert")" = "400" ] && pass "a policy cannot name an unknown provider" || fail "unknown provider accepted"
[ "$(status -X POST -d '{"repositoryFullName":"acme/app","enabled":true,"agentProvider":"9router","agentModel":"ghost"}' "$BASE/agent-jobs/repositories/upsert")" = "400" ] && pass "a policy cannot name a model the provider does not offer" || fail "unknown model accepted"
api -X POST -d '{"repositoryFullName":"acme/app","enabled":true,"roles":["issue_solver"],"targetKinds":["issue"],"agentProvider":"9router","agentModel":"e2e-combo"}' "$BASE/agent-jobs/repositories/upsert" | grep -q '"agentModel":"e2e-combo"' && pass "policy saved with provider and model" || fail "policy not saved"

echo "== policies filter what can be assigned"
OPT=$(api "$BASE/agent-jobs/assign/repositories")
echo "$OPT" | json "d['repositories'][0]['kinds']" | grep -q "\['issue'\]" && pass "the picker offers only issues here" || fail "assign options: $OPT"
echo "$OPT" | json "d['repositories'][0]['provider'] + '/' + d['repositories'][0]['model']" | grep -qx "9router/e2e-combo" && pass "and shows the provider/model the policy picked" || fail "provider/model not shown"
[ "$(status -X POST -d '{"repositoryFullName":"acme/app","issueNumber":5,"targetType":"pull_request","idempotencyKey":"pr-refused"}' "$BASE/agent-jobs/create")" = "403" ] && pass "server refuses a pull request the policy excludes (403)" || fail "PR was not refused"
[ "$(status -X POST -d '{"repositoryFullName":"acme/app","issueNumber":5,"role":"issue_triage","idempotencyKey":"role-refused"}' "$BASE/agent-jobs/create")" = "403" ] && pass "server refuses a role the policy excludes (403)" || fail "role not refused"
[ "$(status -X POST -d '{"repositoryFullName":"acme/app","issueNumber":5,"agentProvider":"codex-cli","idempotencyKey":"prov-refused"}' "$BASE/agent-jobs/create")" = "403" ] && pass "server refuses a provider other than the policy's (403)" || fail "provider override accepted"

run_job() { # key title number -> prints job id once terminal
    local id
    id=$(api -X POST -d "{\"repositoryFullName\":\"acme/app\",\"issueNumber\":$3,\"issueTitle\":\"$2\",\"idempotencyKey\":\"$1\"}" "$BASE/agent-jobs/create" | json 'd["job"]["id"]')
    for _ in $(seq 1 150); do
        state=$(api "$BASE/agent-jobs/get?jobId=$id" | json 'd["job"]["state"]')
        case "$state" in SUCCEEDED|FAILED|CANCELLED|TIMED_OUT) break ;; esac
        sleep 2
    done
    echo "$id"
}
field() { api "$BASE/agent-jobs/get?jobId=$1" | json "d['job'].get('$2')"; }
heads() { gitbox 'git -C /gitroot/acme/app.git for-each-ref --format="%(refname:short)" refs/heads'; }

echo "== job 1: the native agent fixes the bug through the model API"
MAIN_BEFORE=$(gitbox 'git -C /gitroot/acme/app.git rev-parse main')
J1=$(run_job native-1 "add() subtracts" 1)
[ "$(field "$J1" state)" = "SUCCEEDED" ] && pass "job SUCCEEDED" || fail "job state $(field "$J1" state): $(field "$J1" failureMessage)"
[ "$(field "$J1" agentProvider)" = "9router" ] && [ "$(field "$J1" agentModel)" = "e2e-combo" ] && pass "job recorded provider and model" || fail "provider/model not on the job"
BRANCH="agent/issue-1/$J1"
heads | grep -qx "$BRANCH" && pass "branch pushed" || fail "branch missing"
[ "$(gitbox 'git -C /gitroot/acme/app.git rev-parse main')" = "$MAIN_BEFORE" ] && pass "main untouched" || fail "main moved!"
gitbox "git -C /gitroot/acme/app.git show $BRANCH:calc.py" | grep -q "a + b" && pass "fix present on branch" || fail "fix not on branch"
gitbox "git -C /gitroot/acme/app.git show $BRANCH:test_calc.py" | grep -q "assert add" && pass "test file written by the agent is on the branch" || fail "test file missing"
MODELLOG=$(curl -s "localhost:${MODEL_PORT}/_log")
echo "$MODELLOG" | json "all(e.get('auth') for e in d if e['path']=='/v1/chat/completions') and any(e['path']=='/v1/chat/completions' for e in d)" | grep -qx True && pass "the key reached the model API (delivered over the agent protocol)" || fail "model API did not see the key: $MODELLOG"
echo "$MODELLOG" | json "max(e['toolResults'] for e in d if e['path']=='/v1/chat/completions')" | grep -qx 4 && pass "tool results flowed back to the model (4 tool calls ran)" || fail "tool loop incomplete"
echo "$MODELLOG" | json "{e['model'] for e in d if e['path']=='/v1/chat/completions'}" | grep -q "e2e-combo" && pass "the policy's model was requested" || fail "wrong model requested"

echo "== job 2: a model failure fails the job cleanly"
J2=$(run_job native-err "MODEL-ERROR case" 2)
[ "$(field "$J2" state)" = "FAILED" ] && pass "job FAILED" || fail "state $(field "$J2" state)"
field "$J2" failureMessage | grep -q "500" && pass "failure names the model API status" || fail "failure message: $(field "$J2" failureMessage)"
heads | grep -q "issue-2" && fail "branch pushed for a failed job" || pass "nothing pushed"

echo "== hygiene"
sleep 5
LEFT=$(docker ps -a --filter label=agent-platform.instance=e2e-native --format '{{.Names}}' | wc -l)
[ "$LEFT" = "0" ] && pass "no worker containers left behind" || fail "$LEFT worker container(s) left"
LOGS=$(compose logs api 2>&1)
echo "$LOGS" | grep -q "$KEY" && fail "model key found in controller logs" || pass "no model key in controller logs"
[ "$(echo "$LOGS" | grep -c 'tkn=')" = "0" ] && pass "no connection token in controller logs" || fail "tkn= found in controller logs"
EVENTS=$(api "$BASE/agent-jobs/events?jobId=$J1&limit=500")
echo "$EVENTS" | grep -q "$KEY" && fail "model key in job events" || pass "no model key in job events"
for t in job.queued workspace.seeded agent.provider agent.session.ready job.succeeded job.cleaned; do
    echo "$EVENTS" | grep -q "\"$t\"" && pass "event $t" || fail "missing event $t"
done

echo
if [ "$FAILED" = "0" ]; then echo "E2E (native agent, real Docker): ALL CHECKS PASSED"; else echo "E2E (native agent, real Docker): FAILURES"; exit 1; fi
