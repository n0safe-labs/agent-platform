#!/usr/bin/env bash
# End-to-end check of authentication against a throwaway stack with a MOCK GitHub (no real GitHub,
# secrets or your data involved): first-run setup, GitHub App creation, "Sign in with GitHub",
# roles, CSRF, API tokens, logout. Uses its own compose project, ports and database.
#
#   bash scripts/e2e-auth.sh          KEEP=1 bash scripts/e2e-auth.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT="agent-e2e-auth"
API_PORT="${E2E_API_PORT:-3205}"
DB_PORT="${E2E_DB_PORT:-5632}"
MOCK_PORT="${E2E_MOCK_PORT:-4100}"
SETUP_CODE="e2e-setup-code"
OVERRIDE="$(mktemp)"

compose() { docker compose -p "$PROJECT" -f docker-compose.yml -f "$OVERRIDE" "$@"; }
cleanup() {
    if [ "${KEEP:-0}" = "1" ]; then echo "KEEP=1: stack left running (project $PROJECT)"; else compose down -v --remove-orphans >/dev/null 2>&1 || true; fi
    rm -f "$OVERRIDE"
}
trap cleanup EXIT

cat > "$OVERRIDE" <<YAML
services:
  db:
    ports: !override
      - "127.0.0.1:${DB_PORT}:5432"
  mockgithub:
    image: node:22-alpine
    command: node /mock.mjs
    volumes:
      - ./scripts/mock-github.mjs:/mock.mjs:ro
    ports:
      - "127.0.0.1:${MOCK_PORT}:4000"
    networks:
      - controller
  api:
    ports: !override
      - "127.0.0.1:${API_PORT}:3005"
    depends_on:
      mockgithub:
        condition: service_started
      db:
        condition: service_healthy
    environment:
      AGENT_ENABLED: "false"
      AGENT_WORKER_RUNTIME: fake
      AGENT_INSTANCE_ID: e2e-auth
      PLATFORMS_ENABLED: github
      AUTH_SETUP_CODE: "${SETUP_CODE}"
      AUTH_BASE_URL: "http://localhost:${API_PORT}"
      WEB_URL: "http://localhost:3000"
      GITHUB_WEB_URL: "http://mockgithub:4000"
      GITHUB_API_BASE: "http://mockgithub:4000"
      PUBLIC_API_URL: ""
networks:
  workers:
    name: agent-e2e-auth-workers
YAML

echo "== start stack (mock GitHub + api + db)"
compose up -d --build api >/dev/null
for _ in $(seq 1 90); do curl -sf "localhost:${API_PORT}/health" >/dev/null 2>&1 && break; sleep 1; done
curl -sf "localhost:${API_PORT}/health" >/dev/null || { echo "API did not become healthy"; compose logs api | tail -30; exit 1; }

python3 scripts/e2e-auth.py "$API_PORT" "$MOCK_PORT" "$SETUP_CODE"
