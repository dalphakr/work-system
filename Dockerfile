# syntax=docker/dockerfile:1

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN npm install -g pnpm@12.23.0 && npm cache clean --force

# Build bundled plugins (Markdown, Media, PDF, Text Editor) and release metadata when release
# identity build arguments are supplied.
FROM base AS plugins-builder
ARG WORK_SYSTEM_RELEASE_VERSION=""
ARG WORK_SYSTEM_RELEASE_COMMIT=""
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ ./patches/
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/local/package.json apps/local/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/editor/package.json packages/editor/package.json
COPY packages/markdown/package.json packages/markdown/package.json
COPY packages/plugin-runtime/package.json packages/plugin-runtime/package.json
COPY packages/protocol/package.json packages/protocol/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY plugins/markdown/package.json plugins/markdown/package.json
COPY plugins/pdf/package.json plugins/pdf/package.json
COPY plugins/text-editor/package.json plugins/text-editor/package.json

RUN if [ -n "$WORK_SYSTEM_RELEASE_VERSION" ] || [ -n "$WORK_SYSTEM_RELEASE_COMMIT" ]; then \
      pnpm \
        --filter @work-system/markdown-screen... \
        --filter @work-system/text-editor-screen... \
        --filter @work-system/pdf-screen... \
        --filter @work-system/server... \
        install --frozen-lockfile; \
    fi

COPY tsconfig.base.json ./
COPY ops/build-server-release.mjs ops/build-server-release.mjs
COPY ops/compliance/ ops/compliance/
COPY LICENSE NOTICE TRADEMARK.md THIRD_PARTY_NOTICES.md ./
COPY licenses/ licenses/
RUN node ops/compliance/distribution.mjs /app/release-notices "$WORK_SYSTEM_RELEASE_VERSION" "$WORK_SYSTEM_RELEASE_COMMIT"
ENV WORK_SYSTEM_MODULE_REPORT=/app/release-notices/bundles
COPY apps/server apps/server
COPY packages packages
COPY plugins plugins

RUN mkdir -p /app/apps/server/dist && \
    if [ -n "$WORK_SYSTEM_RELEASE_VERSION" ] || [ -n "$WORK_SYSTEM_RELEASE_COMMIT" ]; then \
      pnpm --filter @work-system/server exec tsx /app/ops/build-server-release.mjs \
        --version "$WORK_SYSTEM_RELEASE_VERSION" \
        --commit "$WORK_SYSTEM_RELEASE_COMMIT"; \
    fi

# Build the cloud Agent OAuth consent page that the server serves at
# /oauth/consent with its /assets (P-271).
FROM plugins-builder AS consent-builder
COPY apps/web apps/web
RUN pnpm --filter @work-system/web... install --frozen-lockfile && \
    pnpm --filter @work-system/web exec vite build --config vite.oauth.config.mjs

# Install production-only dependencies for @work-system/server and its workspace
# dependencies, including Linux embedded-postgres binary symlink hydration.
FROM base AS prod-deps
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ ./patches/
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/local/package.json apps/local/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/editor/package.json packages/editor/package.json
COPY packages/markdown/package.json packages/markdown/package.json
COPY packages/plugin-runtime/package.json packages/plugin-runtime/package.json
COPY packages/protocol/package.json packages/protocol/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY plugins/markdown/package.json plugins/markdown/package.json
COPY plugins/pdf/package.json plugins/pdf/package.json
COPY plugins/text-editor/package.json plugins/text-editor/package.json

RUN pnpm --filter @work-system/server... install --frozen-lockfile --prod

# Final minimal runtime image.
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS runtime
ARG CODEX_VERSION=0.172.0

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates tini python3 && \
    rm -rf /var/lib/apt/lists/* && \
    npm install -g "@openai/codex@${CODEX_VERSION}" && \
    codex --version && \
    npm cache clean --force

WORKDIR /app

COPY --from=consent-builder /app/release-notices/ /app/licenses/
RUN test -s /app/licenses/LICENSE && test -s /app/licenses/NOTICE && \
    test -s /app/licenses/THIRD-PARTY-NOTICES.txt && test -s /app/licenses/sbom.cdx.json
COPY --from=prod-deps /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=prod-deps /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=prod-deps /app/packages/markdown/node_modules ./packages/markdown/node_modules
COPY --from=prod-deps /app/packages/plugin-runtime/node_modules ./packages/plugin-runtime/node_modules
COPY --from=prod-deps /app/packages/protocol/node_modules ./packages/protocol/node_modules
COPY --from=prod-deps /app/packages/ui/node_modules ./packages/ui/node_modules

COPY tsconfig.base.json ./
COPY ops/standalone-serve.py /app/ops/standalone-serve.py
COPY apps/server ./apps/server
COPY packages/db ./packages/db
COPY packages/markdown ./packages/markdown
COPY packages/plugin-runtime ./packages/plugin-runtime
COPY packages/protocol ./packages/protocol
COPY packages/ui ./packages/ui
COPY --from=plugins-builder /app/apps/server/dist ./apps/server/dist
COPY --from=consent-builder /app/apps/web/dist ./apps/web/dist

RUN cd /app/packages/db && node --input-type=module -e "await import('embedded-postgres')"

RUN mkdir -p /data /app/apps/web/dist/downloads && \
    chown -R node:node /data /app/apps/web/dist/downloads

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    WORK_SYSTEM_DATA_DIR=/data

EXPOSE 3000
VOLUME ["/data"]

USER node
WORKDIR /app/apps/server

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3000}/healthz`).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/bin/python3", "-I", "/app/ops/standalone-serve.py"]
