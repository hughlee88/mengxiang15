#!/usr/bin/env bash
# deploy/deploy.sh — runs ON THE SERVER (in /opt/mengxiang15).
#
#   ./deploy.sh deploy <tag>   pull image <tag>, migrate DB, restart app/worker, health-check;
#                              on failed health check, automatically go back to the previous tag
#   ./deploy.sh rollback       go back to the previous tag (no migration)
#   ./deploy.sh rollback <tag> go to a specific earlier tag (see ./deploy.sh history)
#   ./deploy.sh status         show current / previous tag and container state
#   ./deploy.sh history        list recently deployed tags (newest last)
#   ./deploy.sh check-ready    readiness report (node dist/check-ready.js in the app container)
#   ./deploy.sh admin-create   create the first ADMIN; reads 4 lines from stdin:
#                              email, name, phone (may be empty), password  (used by admin-create.yml)
#   ./deploy.sh sample-import  register sample listings; reads a .tar.gz (manifest.json + media) from stdin
#                              (used by sample-listings.yml). SAMPLE_REPLACE=1 recreates existing ones.
#   ./deploy.sh translator-setup  turn on Claude auto translation; reads the API key (1 line) from stdin
#                              (used by translator-setup.yml). Writes .env, recreates app+worker, queues jobs.
#   ./deploy.sh kakao-geocode-setup  connect Kakao address → map point; reads the Kakao REST API key (1 line) from
#                              stdin (used by kakao-geocode-setup.yml). Writes KAKAO_REST_API_KEY into .env,
#                              recreates app+worker, makes one test lookup (node dist/geocode-setup.js).
#
# Optional environment (set by .github/workflows/deploy.yml):
#   APP_IMAGE=<registry/name>  image repository; stored in release.env next to APP_TAG
#                              (overrides APP_IMAGE in .env)
#   M15_REGISTRY_LOGIN=<host>  read "user\ntoken" from stdin and `docker login <host>` into a
#                              temporary DOCKER_CONFIG that is deleted when this script exits
#                              (short-lived GITHUB_TOKEN; nothing is stored on the server)
#
# State files (next to this script):
#   release.env         APP_TAG=<current> [+ APP_IMAGE=<repo>]   (read by docker compose)
#   .deploy/previous    previous tag
#   .deploy/history     one tag per line, append-only
set -Eeuo pipefail

cd "$(dirname "$(readlink -f "$0")")"
STATE_DIR=.deploy
mkdir -p "$STATE_DIR"
touch "$STATE_DIR/history"

HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }

[ -f .env ] || { echo "missing .env (run the server-bootstrap workflow, or copy from .env.example)"; exit 1; }

# Data disk guard: if bootstrap mounted a block storage volume, refuse to run
# while it is not mounted (postgres would otherwise create an EMPTY database
# on the root disk and the app would come up without customer files).
if [ -f .data-disk ]; then
  mp="$(cat .data-disk)"
  mountpoint -q "$mp" || { log "ERROR: data disk is not mounted at $mp — not starting anything. Check the block storage in the NCP console."; exit 1; }
fi
[ -d data/storage ] && [ -d data/postgres ] || { log "ERROR: data/storage or data/postgres missing (run the server-bootstrap workflow)"; exit 1; }

if [ -n "${M15_REGISTRY_LOGIN:-}" ]; then
  [[ "$M15_REGISTRY_LOGIN" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "invalid registry host"; exit 1; }
  IFS= read -r _reg_user || true
  IFS= read -r _reg_token || true
  if [ -n "${_reg_token:-}" ]; then
    DOCKER_CONFIG="$(mktemp -d)"; export DOCKER_CONFIG
    trap 'rm -rf "$DOCKER_CONFIG"' EXIT
    printf '%s' "$_reg_token" | docker login "$M15_REGISTRY_LOGIN" -u "${_reg_user:-token}" --password-stdin >/dev/null
    log "registry login: $M15_REGISTRY_LOGIN (temporary)"
  fi
  unset _reg_user _reg_token
fi

compose() { docker compose --env-file .env --env-file release.env "$@"; }

current_tag() { sed -n 's/^APP_TAG=//p' release.env 2>/dev/null || true; }

valid_tag() { [[ "$1" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || { echo "invalid tag: $1"; exit 1; }; }

current_image() { sed -n 's/^APP_IMAGE=//p' release.env 2>/dev/null || true; }

set_tag() {
  valid_tag "$1"
  local image="${APP_IMAGE:-$(current_image)}" tmp
  if [ -n "$image" ]; then
    [[ "$image" =~ ^[a-z0-9._/:-]{1,200}$ ]] || { echo "invalid image: $image"; exit 1; }
  fi
  tmp="$(mktemp release.env.XXXX)"
  printf 'APP_TAG=%s\n' "$1" > "$tmp"
  [ -z "$image" ] || printf 'APP_IMAGE=%s\n' "$image" >> "$tmp"
  chmod 644 "$tmp"
  mv "$tmp" release.env
}

wait_healthy() {
  local cid status waited=0
  cid="$(compose ps -q app)"
  [ -n "$cid" ] || { log "app container not found"; return 1; }
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid")"
    case "$status" in
      healthy) log "app is healthy"; return 0 ;;
      none)    log "no healthcheck defined; assuming ok"; return 0 ;;
    esac
    sleep 5; waited=$((waited + 5))
  done
  log "app not healthy after ${HEALTH_TIMEOUT}s (last status: $status)"
  # Never print app logs here: this script's output appears in GitHub Actions logs, which are PUBLIC
  # for this repository and app logs may contain personal data. Save them on the server instead.
  local f="$STATE_DIR/failed-$(date +%Y%m%d-%H%M%S).log"
  compose logs --tail=200 app > "$f" 2>&1 || true
  chmod 600 "$f" 2>/dev/null || true
  log "app logs saved on the server: $f (not printed — Actions logs are public)"
  return 1
}

migrate() {
  # Runs only if the image contains Prisma migrations.
  log "running database migrations (if any)"
  compose run --rm --no-deps -T app sh -c \
    'if [ -d prisma/migrations ]; then exec npx --no-install prisma migrate deploy; else echo "no prisma/migrations in image; skipping"; fi'
}

start() {
  compose up -d --remove-orphans
}

cmd_deploy() {
  local new="${1:?usage: deploy.sh deploy <tag>}" old
  old="$(current_tag)"
  log "deploying tag=$new (current=${old:-none})"

  set_tag "$new"
  if ! compose pull app; then
    log "pull failed; keeping current tag"; [ -n "$old" ] && set_tag "$old"; exit 1
  fi
  # Make sure the on-server DB is up before migrating (db profile only).
  if compose config --services | grep -qx postgres; then
    compose up -d --wait postgres
  fi

  if ! migrate; then
    log "migration FAILED; app not restarted, staying on ${old:-none}"
    [ -n "$old" ] && set_tag "$old"; exit 1
  fi

  start
  if wait_healthy; then
    [ -n "$old" ] && [ "$old" != "$new" ] && echo "$old" > "$STATE_DIR/previous"
    echo "$new" >> "$STATE_DIR/history"
    docker image prune -f --filter "until=720h" >/dev/null 2>&1 || true
    log "deploy OK: $new"
  else
    if [ -n "$old" ]; then
      log "health check failed -> automatic rollback to $old"
      set_tag "$old"; start; wait_healthy || true
    fi
    log "NOTE: DB migrations from $new (if any) were NOT reverted. See deploy/README.md."
    exit 1
  fi
}

cmd_rollback() {
  local target="${1:-}" cur
  cur="$(current_tag)"
  [ -n "$target" ] || target="$(cat "$STATE_DIR/previous" 2>/dev/null || true)"
  [ -n "$target" ] || { log "no previous tag recorded; use: deploy.sh rollback <tag>"; exit 1; }
  log "rolling back: $cur -> $target"
  set_tag "$target"
  compose pull app
  start
  wait_healthy
  [ -n "$cur" ] && echo "$cur" > "$STATE_DIR/previous"
  echo "$target" >> "$STATE_DIR/history"
  log "rollback OK: now $target (previous=$cur)"
}

app_cid() {
  local cid; cid="$(compose ps -q app)"
  [ -n "$cid" ] || { log "app container is not running (deploy first)"; exit 1; }
  printf '%s' "$cid"
}

cmd_check_ready() {
  docker exec "$(app_cid)" node dist/check-ready.js
}

cmd_admin_create() {
  # Values come on stdin and go straight into the container's stdin, so they
  # never appear in a command line (ps), a file, or the logs.
  docker exec -i "$(app_cid)" sh -c '
    IFS= read -r ADMIN_EMAIL; IFS= read -r ADMIN_NAME; IFS= read -r ADMIN_PHONE; IFS= read -r ADMIN_PASSWORD
    export ADMIN_EMAIL ADMIN_NAME ADMIN_PHONE ADMIN_PASSWORD
    exec node dist/admin-create.js'
}

cmd_sample_import() {
  # The package streams through stdin into the app container's disk-backed tmp dir, then is removed.
  docker exec -i -e SAMPLE_REPLACE="${SAMPLE_REPLACE:-}" "$(app_cid)" sh -c '
    set -e; d=$(mktemp -d /var/tmp/m15media/samples.XXXXXX); trap "rm -rf \"$d\"" EXIT
    tar -xzf - -C "$d"; node dist/sample-listings.js "$d"'
}

cmd_translator_setup() {
  # API key arrives on stdin (never on a command line or in a log). Writes TRANSLATOR=claude and
  # ANTHROPIC_API_KEY into .env (mode 600), restarts app + worker so they read it, then turns the
  # autoTranslate flag on and queues missing translations (node dist/translate-setup.js).
  local key tmp
  IFS= read -r key || true
  key="$(printf '%s' "$key" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
  [[ "$key" =~ ^[A-Za-z0-9_-]{20,300}$ ]] || { log "ERROR: API key is empty or has unexpected characters"; exit 1; }
  tmp="$(mktemp .env.XXXX)"; chmod 600 "$tmp"
  grep -vE '^[[:space:]]*#?[[:space:]]*(TRANSLATOR|ANTHROPIC_API_KEY)=' .env > "$tmp" || true
  { printf '\n# 자동 번역 (Actions → Translator setup)\nTRANSLATOR=claude\n'; printf 'ANTHROPIC_API_KEY=%s\n' "$key"; } >> "$tmp"
  mv "$tmp" .env; chmod 600 .env; unset key
  local svcs="app"; compose config --services | grep -qx worker && svcs="app worker"
  log ".env updated (TRANSLATOR=claude); recreating: $svcs"
  # shellcheck disable=SC2086
  compose up -d --force-recreate --no-deps $svcs
  wait_healthy || { log "ERROR: app is not healthy after restart"; exit 1; }
  docker exec "$(app_cid)" node dist/translate-setup.js
}

cmd_kakao_geocode_setup() {
  # REST API key arrives on stdin (never on a command line or in a log). Writes KAKAO_REST_API_KEY into .env (mode 600),
  # restarts app + worker so they read it, then makes one test lookup; the worker fills missing points afterwards.
  local key tmp
  IFS= read -r key || true
  key="$(printf '%s' "$key" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
  [[ "$key" =~ ^[A-Za-z0-9_-]{20,300}$ ]] || { log "ERROR: REST API key is empty or has unexpected characters"; exit 1; }
  tmp="$(mktemp .env.XXXX)"; chmod 600 "$tmp"
  grep -vE '^[[:space:]]*#?[[:space:]]*KAKAO_REST_API_KEY=' .env > "$tmp" || true
  { printf '\n# 카카오 주소→좌표 (Actions → Kakao geocode setup)\n'; printf 'KAKAO_REST_API_KEY=%s\n' "$key"; } >> "$tmp"
  mv "$tmp" .env; chmod 600 .env; unset key
  local svcs="app"; compose config --services | grep -qx worker && svcs="app worker"
  log ".env updated (KAKAO_REST_API_KEY); recreating: $svcs"
  # shellcheck disable=SC2086
  compose up -d --force-recreate --no-deps $svcs
  wait_healthy || { log "ERROR: app is not healthy after restart"; exit 1; }
  docker exec "$(app_cid)" node dist/geocode-setup.js
}

case "${1:-}" in
  deploy)   shift; cmd_deploy "$@" ;;
  rollback) shift; cmd_rollback "$@" ;;
  status)   echo "current:  $(current_tag)"; echo "previous: $(cat "$STATE_DIR/previous" 2>/dev/null)"; compose ps ;;
  history)  tail -n 20 "$STATE_DIR/history" ;;
  check-ready)  cmd_check_ready ;;
  admin-create) cmd_admin_create ;;
  sample-import) cmd_sample_import ;;
  translator-setup) cmd_translator_setup ;;
  kakao-geocode-setup) cmd_kakao_geocode_setup ;;
  *) sed -n '2,32p' "$0"; exit 1 ;;
esac
