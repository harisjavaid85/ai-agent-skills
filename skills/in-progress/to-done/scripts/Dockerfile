FROM node:22-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
      git curl jq ca-certificates gnupg \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
       -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
       > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*

# Resolves pnpm to the version each project pins in packageManager.
RUN corepack enable

# Installed as root: npm's global prefix is not writable by the agent user.
RUN npm install -g @openai/codex

# Sandcastle checks these against its containerUid/containerGid before starting
# a container, so build-image.sh passes the host user's values.
ARG AGENT_UID=1000
ARG AGENT_GID=1000
RUN groupmod -o -g $AGENT_GID node \
  && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node
USER ${AGENT_UID}:${AGENT_GID}

ENV PATH="/home/agent/.local/bin:$PATH"

# pnpm 11 reads none of this from .npmrc or npm_config_*; its own config is
# ~/.config/pnpm/config.yaml, in camelCase. The generous fetch timeout is
# because one timed-out tarball fails a whole phase.
RUN mkdir -p /home/agent/.config/pnpm /home/agent/.pnpm-store \
  && printf 'storeDir: /home/agent/.pnpm-store\nfetchTimeout: 600000\nfetchRetries: 5\n' \
       > /home/agent/.config/pnpm/config.yaml

RUN curl -fsSL https://claude.ai/install.sh | bash

# Language toolchains belong to the project's `.to-done/Dockerfile`, which
# builds FROM this image.

WORKDIR /home/agent

# Sandcastle bind-mounts the git worktree at /home/agent/workspace and starts
# the container's working directory there. PID 1 exits on SIGTERM, so closing
# a session (docker stop) ends every process in it at once, not after the
# grace period: a PID 1 without a handler never receives the signal.
ENTRYPOINT ["sh", "-c", "trap 'exit 0' TERM INT; sleep infinity & wait"]
