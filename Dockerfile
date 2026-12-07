# syntax=docker/dockerfile:1.7
#
# mengxiang15 — app + worker image (same image, different command)
#
#   docker build -t mengxiang15:local .
#   docker run --rm -p 3000:3000 --env-file deploy/.env mengxiang15:local
#
# Requirements on the app side (not owned by devops):
#   - next.config.ts must set `output: "standalone"` (build fails with a clear
#     message otherwise).
#   - `prisma migrate deploy` runs from this image at deploy time
#     (`npx --no-install prisma migrate deploy`). The prisma CLI is listed in
#     devDependencies, but package-lock.json marks it as a production package
#     because @prisma/client declares it as a peer dependency, so
#     `npm ci --omit=dev` installs it. The prod-deps stage asserts this and
#     downloads the schema engine; if a lockfile change ever drops it, the build
#     fails there with a clear message (fix: move prisma to "dependencies").
#   - prisma.config.ts must not import devDependencies (it is loaded by
#     `migrate deploy` in the runtime image).
#
# NEXT_PUBLIC_* variables are inlined at build time. Pass them as build args
# if the app ever needs them (none required today).

ARG NODE_VERSION=22

############################
# 1) deps: full install (dev deps needed for build)
############################
# Install scripts are skipped here (only package.json/lock are in this layer,
# so a root `postinstall: prisma generate` would fail without prisma/).
# Dependency install scripts are re-run in the builder via `npm rebuild`.
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 CHECKPOINT_DISABLE=1
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund

############################
# 2) prod-deps: runtime node_modules only (worker, prisma migrate)
############################
FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund
# Prisma picks the schema engine by the OpenSSL it finds. Without openssl here it
# downloads the wrong variant, and at deploy time (non-root, read-only node_modules)
# `migrate deploy` fails with "Can't write to /app/node_modules/@prisma/engines".
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# `prisma migrate deploy` runs inside this image at deploy time. The CLI comes
# from the line above (peer dependency of @prisma/client, so not omitted);
# its postinstall (skipped above) downloads the schema engine -> run it now.
RUN test -f node_modules/prisma/build/index.js || { \
      echo 'ERROR: prisma CLI missing from production node_modules (needed for migrate deploy).'; \
      echo 'Move "prisma" from devDependencies to dependencies in package.json.'; exit 1; } \
 && npm rebuild @prisma/engines prisma \
 && ls node_modules/@prisma/engines/schema-engine-* >/dev/null 2>&1 || { \
      echo 'ERROR: prisma schema engine was not downloaded (npm rebuild @prisma/engines).'; exit 1; }
RUN test -f node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x || { \
      echo 'ERROR: schema-engine-debian-openssl-3.0.x missing (runtime is bookworm / OpenSSL 3).'; \
      ls node_modules/@prisma/engines/; exit 1; }

############################
# 3) builder: next build (standalone)
############################
FROM node:${NODE_VERSION}-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 CHECKPOINT_DISABLE=1
# Placeholder only, so `prisma generate` / config loading does not fail at
# build time. Not a secret; the real value is supplied at runtime.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm rebuild
RUN if [ -f prisma/schema.prisma ] || [ -d prisma/schema ]; then npx --no-install prisma generate; fi
RUN npm run build
# Background worker: esbuild bundle of worker/index.ts (packages external ->
# resolved from the full prod node_modules at runtime).
# build:scripts (if the app defines it) bundles one-off CLIs the same way, e.g.
# dist/admin-create.js (first ADMIN), dist/check-ready.js, dist/trial-demo.js.
# Everything in dist/ is shipped, so `node dist/<name>.js` works in the image.
RUN npm run build:worker && npm run build:scripts --if-present && test -f dist/worker.js
RUN test -f .next/standalone/server.js || { \
      echo 'ERROR: .next/standalone/server.js not found.'; \
      echo 'Add  output: "standalone"  to next.config.ts.'; exit 1; }
# Stage everything the runtime needs into /out so optional paths
# (prisma/, prisma.config.ts) never break a COPY.
RUN mkdir -p /out/.next /out/public /out/dist \
 && cp -a .next/standalone/. /out/ \
 && cp -a .next/static /out/.next/static \
 && { [ -d public ] && cp -a public/. /out/public/ || true; } \
 && { [ -d prisma ] && cp -a prisma /out/prisma || true; } \
 && { [ -f prisma.config.ts ] && cp -a prisma.config.ts /out/ || true; } \
 && cp -a dist/. /out/dist/ \
 && { [ -d src/server/db/generated ] && mkdir -p /out/src/server/db && cp -a src/server/db/generated /out/src/server/db/generated || true; }

############################
# 4) runtime
############################
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# ffmpeg/ffprobe: video transcoding (worker), photo downscale/thumbnails, probing.
#   Debian bookworm ships ffmpeg 5.1, which cannot decode HEIF stills ->
# libheif-examples: provides /usr/bin/heif-convert (HEIC/HEIF -> JPEG,
#   src/server/media/transcode.ts). In bookworm (libheif 1.15) the HEVC decoder
#   is linked into libheif1 directly. From libheif 1.16 (trixie+) decoders are
#   separate plugin packages pulled in only as Recommends, so install
#   libheif-plugin-libde265 explicitly when the distro has it.
# fonts-wqy-microhei: CJK (Simplified Chinese + Hangul) TrueType font for the
#   QR card PDF; default path /usr/share/fonts/truetype/wqy/wqy-microhei.ttc
#   (src/server/qr/font.ts). Without it the PDF falls back to ASCII text.
# tini: proper signal handling (graceful shutdown on SIGTERM).
RUN apt-get update \
 && heif_plugin="$(apt-cache show libheif-plugin-libde265 >/dev/null 2>&1 && echo libheif-plugin-libde265 || true)" \
 && apt-get install -y --no-install-recommends \
      ffmpeg libheif-examples $heif_plugin ca-certificates openssl tini fonts-wqy-microhei \
 && rm -rf /var/lib/apt/lists/* \
 && test -f /usr/share/fonts/truetype/wqy/wqy-microhei.ttc \
 && command -v ffmpeg && command -v ffprobe && command -v heif-convert

# postgresql-client-16: pg_dump for the admin "DB 백업 내려받기" (/admin/archive,
#   src/server/ops/db-backup.ts, PG_DUMP_PATH). The server is PostgreSQL 16 and
#   pg_dump must be the server's major version or newer; bookworm only ships 15,
#   so use the official PGDG repo (apt.postgresql.org) with its signing key,
#   pinned to major 16. Only the client package, no recommends.
#   (deploy/backup.sh does NOT use this; it runs pg_dump in the postgres container.)
ARG PG_CLIENT_MAJOR=16
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl gnupg \
 && install -d -m 0755 /usr/share/postgresql-common/pgdg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
      | gpg --dearmor -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg \
 && gpg --show-keys --with-colons /usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg \
      | grep -q '^fpr:::::::::B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8:' \
      || { echo "PGDG signing key fingerprint mismatch" >&2; exit 1; } \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-${PG_CLIENT_MAJOR} \
 && apt-get purge -y --auto-remove curl gnupg \
 && rm -rf /var/lib/apt/lists/* \
 && ln -sf /usr/lib/postgresql/${PG_CLIENT_MAJOR}/bin/pg_dump /usr/local/bin/pg_dump \
 && pg_dump --version | grep ' 16\.'

# Media tool paths (overridable in .env). MEDIA_TMP_DIR holds per-job work dirs
# (raw upload copy up to 2 GiB + transcode output); compose mounts a
# disk-backed volume here. TMPDIR points os.tmpdir() (probe/thumb helpers) at
# the same place. Docker copies this dir's ownership (node) into a new empty
# named volume on first mount, so the non-root user can write to it.
ENV FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe \
    HEIF_CONVERT_PATH=/usr/bin/heif-convert \
    PG_DUMP_PATH=/usr/lib/postgresql/${PG_CLIENT_MAJOR}/bin/pg_dump \
    MEDIA_TMP_DIR=/var/tmp/m15media \
    TMPDIR=/var/tmp/m15media

# Full production node_modules first (worker, prisma CLI), then the traced
# standalone output on top (server.js + its node_modules subset).
# Code stays root-owned (read-only for the app user); only cache/tmp are writable.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder   /out/ ./
COPY package.json ./package.json

ARG GIT_SHA=unknown
ENV APP_VERSION=${GIT_SHA}
LABEL org.opencontainers.image.revision=${GIT_SHA} \
      org.opencontainers.image.title="mengxiang15"

# Writable dirs for the non-root user (Next cache, media work dir)
RUN mkdir -p /app/.next/cache /var/tmp/m15media \
 && chown -R node:node /app/.next/cache /var/tmp/m15media \
 && chmod 0700 /var/tmp/m15media

# migrate deploy must find its engine without downloading anything (code is read-only for `node`).
RUN test -f node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x

USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
# Worker overrides this with ["node", "dist/worker.js"] (deploy/docker-compose.yml).
# One-off scripts: docker compose run --rm app node dist/admin-create.js
CMD ["node", "server.js"]
