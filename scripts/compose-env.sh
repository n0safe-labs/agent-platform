#!/usr/bin/env bash
# Run a command with THIS product's compose environment.
#
# Started from the org root (`bun run product agent-platform dev ...`), the process inherits the root `.env`: variables that mean
# something else for another product (a project name, WEB_PORT, API_PORT, WEB_URL...). A shell variable beats this product's own
# `.env` in docker compose, so without this the stack would start under another name, on other ports, and CORS would reject the
# dashboard. Here those names are cleared, so the values come from this folder's `.env` or from the defaults in docker-compose.yml
# (web 9000, api 9005, db 9432).
set -euo pipefail
cd "$(dirname "$0")/.."
for name in COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_FILE COMPOSE_ENV_FILES \
    WEB_PORT API_PORT DB_PORT DB_BIND WEB_URL AUTH_BASE_URL VITE_API_URL API_CORS_ORIGINS LOCAL_WEB_PORT \
    PUBLIC_API_URL PUBLIC_HOSTNAME AGENT_WORKER_NETWORK DATABASE_URL; do
    unset "$name"
done
export COMPOSE_PROJECT_NAME=agent-platform
exec "$@"
