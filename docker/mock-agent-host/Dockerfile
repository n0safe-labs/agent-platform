# TEST-ONLY worker image: same hardening/user/workdir as the real worker, but the agent host is a
# deterministic mock (no model, no credentials). Used to verify the real Docker flow in CI/dev.
# Build: docker build -f docker/mock-agent-host/Dockerfile -t agent-platform-worker:mock docker/mock-agent-host
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 agent \
    && mkdir -p /workspace /opt/mock && chown -R agent:agent /workspace /home/agent \
    && git config --system user.name agent-platform && git config --system user.email agent-platform@localhost \
    && git config --system --add safe.directory /workspace
WORKDIR /opt/mock
RUN npm init -y >/dev/null && npm install ws@8 >/dev/null 2>&1
COPY mock-host.mjs /opt/mock/mock-host.mjs
USER agent
WORKDIR /workspace
ENV AHP_PORT=8790
ENTRYPOINT ["node", "/opt/mock/mock-host.mjs"]
