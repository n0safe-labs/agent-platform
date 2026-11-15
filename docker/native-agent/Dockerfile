# Worker image for providers that use the platform's built-in agent (9router, OpenAI-compatible APIs).
# No vendor CLI and no downloads at run time: a Node process speaking AHP, driving an OpenAI-compatible API.
# Same user, workdir and hardening expectations as the VS Code-host worker image.
# Build: docker build -f docker/native-agent/Dockerfile -t agent-platform-worker:native docker/native-agent
FROM node:22-bookworm-slim

# Source revision this image was built from (set by CI or `docker build --build-arg`): the API reports a stale image.
ARG AGENT_BUILD_SHA=""
LABEL agent-platform.source.sha=$AGENT_BUILD_SHA
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates ripgrep python3 make chromium fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 agent \
    && mkdir -p /workspace /opt/native-agent \
    && chown -R agent:agent /workspace /home/agent \
    && git config --system user.name agent-platform \
    && git config --system user.email agent-platform@localhost \
    && git config --system --add safe.directory /workspace
WORKDIR /opt/native-agent
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1
COPY *.mjs ./
USER agent
WORKDIR /workspace
ENV AHP_PORT=8790 HOME=/home/agent CHROMIUM_PATH=/usr/bin/chromium PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
EXPOSE 8790
ENTRYPOINT ["node", "/opt/native-agent/native-agent.mjs"]
