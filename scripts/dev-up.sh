#!/usr/bin/env bash
# Start the whole platform locally (db, api, web) behind a Cloudflare tunnel so GitHub can deliver webhooks to
# your machine:
#   - with CLOUDFLARE_TUNNEL_TOKEN and PUBLIC_HOSTNAME in .env: your own domain (e.g. agent.sebille.dev), a stable URL;
#   - otherwise a quick tunnel (random *.trycloudflare.com hostname that changes on every start).
#
#   bash scripts/dev-up.sh          # start (or refresh the tunnel URL)
#   bash scripts/dev-up.sh down     # stop everything (keeps the database volume)
#   bash scripts/dev-up.sh logs     # follow api + tunnel logs
set -euo pipefail
cd "$(dirname "$0")/.."
# Always this product's own stack: a COMPOSE_PROJECT_NAME inherited from another product's .env (the org root) would start a second stack beside it.
for name in COMPOSE_PROFILES COMPOSE_FILE COMPOSE_ENV_FILES WEB_PORT API_PORT DB_PORT DB_BIND WEB_URL AUTH_BASE_URL VITE_API_URL API_CORS_ORIGINS LOCAL_WEB_PORT AGENT_WORKER_NETWORK DATABASE_URL; do unset "$name"; done
export COMPOSE_PROJECT_NAME=agent-platform


# A value from the environment, else from .env (read as text: .env is for docker compose, not always valid shell).
setting() {
    local value="${!1:-}"
    if [ -z "$value" ] && [ -f .env ]; then value="$(grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true)"; fi
    printf '%s' "$value"
}

# The published ports, as docker compose will use them: the environment, else .env, else the 9000-range defaults.
API_PORT="$(setting API_PORT)"; API_PORT="${API_PORT:-9005}"
WEB_PORT="$(setting WEB_PORT)"; WEB_PORT="${WEB_PORT:-9000}"

# Named tunnel on your own domain when it is configured, a quick tunnel otherwise.
TUNNEL_TOKEN_SET="$(setting CLOUDFLARE_TUNNEL_TOKEN)"
HOSTNAME_SET="$(setting PUBLIC_HOSTNAME)"
if [ -n "$TUNNEL_TOKEN_SET" ] && [ -n "$HOSTNAME_SET" ]; then
    MODE=domain; TUNNEL_SVC=domain-tunnel
else
    MODE=quick; TUNNEL_SVC=tunnel
fi
COMPOSE=(docker compose --profile "$([ "$MODE" = domain ] && echo domain || echo tunnel)")

case "${1:-up}" in
    # Stop everything whichever tunnel was used.
    down) docker compose --profile tunnel --profile domain down --remove-orphans; exit 0 ;;
    logs) exec "${COMPOSE[@]}" logs -f api "$TUNNEL_SVC" ;;
    up) ;;
    *) echo "usage: $0 [up|down|logs]"; exit 2 ;;
esac

[ -f .env ] || { echo "Missing .env: run 'cp .env.example .env' and fill it in."; exit 1; }
if [ -n "$TUNNEL_TOKEN_SET" ] && [ -z "$HOSTNAME_SET" ]; then
    echo "CLOUDFLARE_TUNNEL_TOKEN is set but PUBLIC_HOSTNAME is not (e.g. agent.sebille.dev): set it, or clear the token to use a quick tunnel."; exit 1
fi

if ! docker image inspect "${AGENT_WORKER_IMAGE:-agent-platform-worker:local}" >/dev/null 2>&1; then
    echo "== building the agent worker image (first time only; downloads the ~640MB host payload)"
    docker build -f docker/Dockerfile.agent-worker -t "${AGENT_WORKER_IMAGE:-agent-platform-worker:local}" .
fi

echo "== starting database, ingress and the Cloudflare tunnel ($MODE)"
"${COMPOSE[@]}" up -d db ingress "$TUNNEL_SVC"

# The ingress config is a bind mount: nginx only notices changes on reload.
"${COMPOSE[@]}" exec -T ingress nginx -s reload >/dev/null 2>&1 || true

if [ "$MODE" = domain ]; then
    # A named tunnel serves a fixed hostname: nothing to discover. The public hostname itself is configured in Cloudflare.
    URL="https://${HOSTNAME_SET}"
else
    tunnel_url() { "${COMPOSE[@]}" logs "$TUNNEL_SVC" 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1 || true; }

    # Quick tunnels are ephemeral: Cloudflare drops them after long idle/sleep ("Tunnel not found") and they
    # cannot be resumed. If the current one is dead, restart the tunnel to get a fresh hostname.
    OLD="$(tunnel_url)"
    if [ -n "$OLD" ] && [ "$(curl -s -m 8 -o /dev/null -w '%{http_code}' "$OLD/ingress-health" 2>/dev/null)" != "200" ]; then
        echo "== previous tunnel $OLD is no longer reachable; restarting the tunnel"
        "${COMPOSE[@]}" restart "$TUNNEL_SVC" >/dev/null
    fi

    echo "== waiting for the tunnel URL"
    URL=""
    for _ in $(seq 1 90); do
        URL="$(tunnel_url)"
        [ -n "$URL" ] && [ "$URL" != "$OLD" -o -z "$OLD" -o "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$URL/ingress-health" 2>/dev/null)" = "200" ] && break
        sleep 1
    done
    [ -n "$URL" ] || { echo "No tunnel URL after 90s:"; "${COMPOSE[@]}" logs "$TUNNEL_SVC" | tail -20; exit 1; }
fi
export PUBLIC_API_URL="$URL"

echo "== starting api + web (PUBLIC_API_URL=$URL)"
"${COMPOSE[@]}" up -d --build api web

echo "== waiting for health"
for _ in $(seq 1 120); do
    curl -sf "localhost:${API_PORT}/health" >/dev/null 2>&1 && curl -sf "localhost:${WEB_PORT}/" >/dev/null 2>&1 && break
    sleep 1
done
curl -sf "localhost:${API_PORT}/health" >/dev/null || { echo "API not healthy"; "${COMPOSE[@]}" logs api | tail -30; exit 1; }
curl -sf "localhost:${WEB_PORT}/" >/dev/null || { echo "Web not healthy"; "${COMPOSE[@]}" logs web | tail -30; exit 1; }

echo "== checking the public path (a new hostname can take a few seconds to resolve)"
REACHABLE=0
for _ in $(seq 1 45); do
    if [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL/ingress-health" 2>/dev/null)" = "200" ]; then REACHABLE=1; break; fi
    sleep 2
done

# Sign-in instructions: first run needs the one-time setup code from the API log.
SETUP_CODE="$("${COMPOSE[@]}" logs api 2>&1 | grep -o 'Setup code: [A-Za-z0-9_-]*' | tail -1 | sed 's/Setup code: //' || true)"
if [ -n "$SETUP_CODE" ] && [ "$(curl -s "localhost:${API_PORT}/auth/status" | grep -o '"needsSetup":true')" != "" ]; then
    SIGNIN="  First run: open the dashboard and enter this setup code to create the GitHub App:
      ${SETUP_CODE}
  Then sign in with the GitHub account that created the App (it becomes the first administrator)."
else
    SIGNIN="  Sign in with GitHub from the dashboard. Recovery: docker compose exec api bun run --cwd apps/api cli add-admin <github-login>"
fi

cat <<MSG

  Dashboard         http://localhost:${WEB_PORT}
  API               http://localhost:${API_PORT}
  Public ingress    ${URL}   $([ "$REACHABLE" = 1 ] && echo "(reachable)" || echo "(NOT reachable yet - wait a bit and retry)")
  GitHub webhook    ${URL}/webhooks/github
$SIGNIN

  Only POST /webhooks/github is exposed publicly (the dashboard and API stay on localhost).
MSG
if [ "$MODE" = domain ]; then
    cat <<MSG
  The tunnel serves your own hostname, so this URL is stable. If it is "NOT reachable", check in Cloudflare Zero Trust
  that the tunnel has a public hostname ${HOSTNAME_SET} -> HTTP, http://ingress:8080 and that the tunnel shows as healthy.
MSG
else
    cat <<MSG
  The URL changes whenever the tunnel restarts; the API re-registers it on the GitHub App at boot.
  For a stable address on your own domain, set PUBLIC_HOSTNAME and CLOUDFLARE_TUNNEL_TOKEN in .env (see .env.example).
MSG
fi
