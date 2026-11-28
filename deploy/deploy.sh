#!/usr/bin/env bash
# deploy/deploy.sh — runs ON THE SERVER (in /opt/mengxiang15).
#
#   ./deploy.sh deploy <tag>   pull image <tag>, migrate DB, restart app/worker, health-check;
#                              on failed health check, automatically go back to the previous tag
#   ./deploy.sh rollback       go back to the previous tag (no migration)
#   ./deploy.sh rollback <tag> go to a specific earlier tag (see ./deploy.sh history)
#   ./deploy.sh status         show current / previous tag and container state
#   ./deploy.sh history        list recently deployed tags (newest last)
#
# State files (next to this script):
#   release.env         APP_TAG=<current>        (read by docker compose)
#   .deploy/previous    previous tag
#   .deploy/history     one tag per line, append-only
set -Eeuo pipefail

cd "$(dirname "$(readlink -f "$0")")"
STATE_DIR=.deploy
mkdir -p "$STATE_DIR"
touch "$STATE_DIR/history"

HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }

[ -f .env ] || { echo "missing .env (copy from .env.example)"; exit 1; }

compose() { docker compose --env-file .env --env-file release.env "$@"; }

current_tag() { sed -n 's/^APP_TAG=//p' release.env 2>/dev/null || true; }

valid_tag() { [[ "$1" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || { echo "invalid tag: $1"; exit 1; }; }

set_tag() {
  valid_tag "$1"
  local tmp; tmp="$(mktemp release.env.XXXX)"
  printf 'APP_TAG=%s\n' "$1" > "$tmp"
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
  compose logs --tail=80 app || true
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

case "${1:-}" in
  deploy)   shift; cmd_deploy "$@" ;;
  rollback) shift; cmd_rollback "$@" ;;
  status)   echo "current:  $(current_tag)"; echo "previous: $(cat "$STATE_DIR/previous" 2>/dev/null)"; compose ps ;;
  history)  tail -n 20 "$STATE_DIR/history" ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
