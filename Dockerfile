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
#   - `prisma migrate deploy` runs from this image at deploy time. If `prisma`
#     and `dotenv` are devDependencies, the prod-deps stage adds them at the
#     versions pinned in package-lock.json (moving them to "dependencies" is cleaner).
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
# `prisma migrate deploy` runs inside this image at deploy time. It needs the
# prisma CLI and dotenv (imported by prisma.config.ts). If they are only
# devDependencies (so not installed above), add them at the exact versions
# pinned in package-lock.json.
RUN --mount=type=cache,target=/root/.npm \
    pkgs="$(node -e ' \
      const l = require("./package-lock.json").packages || {}; \
      const out = []; \
      for (const n of ["prisma", "dotenv"]) { \
        const p = l["node_modules/" + n]; \
        const installed = require("fs").existsSync("node_modules/" + n + "/package.json"); \
        if (p && !installed) out.push(n + "@" + p.version); \
      } \
      console.log(out.join(" "));')" \
 && if [ -n "$pkgs" ]; then echo "adding runtime tools: $pkgs"; \
      npm install --no-save --omit=dev --ignore-scripts --no-audit --no-fund $pkgs; fi \
 && if [ -d node_modules/@prisma/engines ]; then npm rebuild @prisma/engines prisma; fi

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

# Media tool paths (overridable in .env). MEDIA_TMP_DIR holds per-job work dirs
# (raw upload copy up to 2 GiB + transcode output); compose mounts a
# disk-backed volume here. TMPDIR points os.tmpdir() (probe/thumb helpers) at
# the same place. Docker copies this dir's ownership (node) into a new empty
# named volume on first mount, so the non-root user can write to it.
ENV FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe \
    HEIF_CONVERT_PATH=/usr/bin/heif-convert \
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

USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
# Worker overrides this with ["node", "dist/worker.js"] (deploy/docker-compose.yml).
# One-off scripts: docker compose run --rm app node dist/admin-create.js
CMD ["node", "server.js"]
