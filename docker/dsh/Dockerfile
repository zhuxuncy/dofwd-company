FROM node:24-bookworm-slim AS base

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git curl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS engine
WORKDIR /opt/dsh
COPY package.json ./
RUN --mount=type=cache,target=/root/.npm npm install --no-audit --no-fund

FROM base AS runtime
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    jq ripgrep zip unzip tzdata \
    && rm -rf /var/lib/apt/lists/*

RUN deluser --remove-home node 2>/dev/null || true \
    && groupadd --gid 1000 dsh \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash dsh

WORKDIR /opt/dsh
COPY --from=engine /opt/dsh ./
COPY runtime.patch.yml install-profile.mjs ./
RUN node install-profile.mjs
COPY migrate-profile.mjs /opt/dsh/migrate-profile.mjs
COPY write-runtime.mjs /opt/dsh/write-runtime.mjs
COPY plugin-company /opt/dsh/node_modules/@dofwd-company/dsh-plugin-company
COPY --chmod=0555 start /opt/dsh/start

ENV HOME=/home/dsh \
    DSH_HOME=/home/dsh/.dsh \
    DSH_TELEMETRY_DISABLED=1 \
    LANG=C.UTF-8

USER 1000:1000
WORKDIR /home/dsh/workspace
EXPOSE 3080
ENTRYPOINT ["/opt/dsh/start"]
