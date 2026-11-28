#!/usr/bin/env bash
# deploy/backup.sh — daily PostgreSQL backup to S3-compatible Object Storage.
#
#   1. pg_dump (custom format, -Fc) using a postgres:16 container
#   2. verify the dump is readable (pg_restore --list)
#   3. upload dump + .sha256 to s3://$BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX/YYYY/MM/
#   4. delete remote backups older than $BACKUP_RETENTION_DAYS (default 30)
#   5. keep the last 3 dumps locally in $BACKUP_LOCAL_DIR
#
# Only Docker is needed on the host (pg_dump and aws-cli run in containers).
# Works for both the on-server `postgres` service and NCP Cloud DB (DATABASE_URL).
#
# Cron (server timezone Asia/Seoul), every day 04:10:
#   10 4 * * * /opt/mengxiang15/backup.sh >> /opt/mengxiang15/backup.log 2>&1
#
# Manual run:   ./backup.sh
# List backups: ./backup.sh list
# Download:     ./backup.sh fetch <key from list>     (verifies sha256)
# Restore:      ./backup.sh restore <local .dump>     (see restore.md; asks for confirmation)
set -Eeuo pipefail

cd "$(dirname "$(readlink -f "$0")")"
ENV_FILE="${ENV_FILE:-.env}"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE"; exit 1; }
# Parse KEY=VALUE lines without shell evaluation (values may contain & ? $ etc.)
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in ''|'#'*) continue ;; esac
  key="${line%%=*}"; val="${line#*=}"
  case "$key" in *[!A-Za-z0-9_]*|'') continue ;; esac
  case "$val" in \"*\") val="${val:1:${#val}-2}" ;; \'*\') val="${val:1:${#val}-2}" ;; esac
  export "$key=$val"
done < "$ENV_FILE"

: "${DATABASE_URL:?DATABASE_URL not set}"
# libpq rejects Prisma-only URL params such as ?schema=public; strip them.
# Set BACKUP_DATABASE_URL to override completely.
PGURL="${BACKUP_DATABASE_URL:-$(printf '%s' "$DATABASE_URL" | sed -E 's/([?&])(schema|connection_limit|pool_timeout|pgbouncer)=[^&]*&?/\1/g; s/[?&]$//')}"
export PGURL
: "${BACKUP_S3_BUCKET:?BACKUP_S3_BUCKET not set}"
S3_ENDPOINT="${S3_ENDPOINT:-https://kr.object.ncloudstorage.com}"
S3_REGION="${S3_REGION:-kr-standard}"
PREFIX="${BACKUP_S3_PREFIX:-db}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
LOCAL_DIR="${BACKUP_LOCAL_DIR:-/var/backups/mengxiang15}"
NETWORK="${BACKUP_DOCKER_NETWORK:-mengxiang15_net}"
PG_IMAGE="${BACKUP_PG_IMAGE:-postgres:16-alpine}"
AWS_IMAGE="${BACKUP_AWS_IMAGE:-amazon/aws-cli:latest}"
export AWS_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY_ID:-${S3_ACCESS_KEY_ID:-}}"
export AWS_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_ACCESS_KEY:-${S3_SECRET_ACCESS_KEY:-}}"

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }

alert() {
  log "ERROR: $*"
  if [ -n "${BACKUP_ALERT_WEBHOOK:-}" ]; then
    curl -fsS -m 10 -X POST -H 'Content-Type: application/json' \
      --data "{\"text\":\"[mengxiang15 backup] $(hostname): $*\"}" \
      "$BACKUP_ALERT_WEBHOOK" >/dev/null 2>&1 || true
  fi
}
trap 'alert "backup failed at line $LINENO"' ERR

# Use the compose network only if it exists (on-server postgres); else host network.
net_args=(--network host)
if docker network inspect "$NETWORK" >/dev/null 2>&1; then net_args=(--network "$NETWORK"); fi

aws_cli() {
  # -e NAME (no value) passes the variable from this shell, so secrets do not
  # appear in `ps` output or shell history.
  docker run --rm \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
    -e AWS_DEFAULT_REGION="$S3_REGION" \
    -e AWS_REQUEST_CHECKSUM_CALCULATION=when_required \
    -e AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    -v "$LOCAL_DIR:/backup" \
    "$AWS_IMAGE" --endpoint-url "$S3_ENDPOINT" "$@"
}

case "${1:-}" in
  list)
    mkdir -p "$LOCAL_DIR"
    aws_cli s3 ls "s3://$BACKUP_S3_BUCKET/$PREFIX/" --recursive
    exit 0 ;;
  fetch)
    # ./backup.sh fetch db/2026/12/mengxiang15-20261215-041000.dump
    key="${2:?usage: backup.sh fetch <key from list>}"
    name="$(basename "$key")"
    mkdir -p "$LOCAL_DIR/restore"
    aws_cli s3 cp "s3://$BACKUP_S3_BUCKET/$key"        "/backup/restore/$name"        --only-show-errors
    aws_cli s3 cp "s3://$BACKUP_S3_BUCKET/$key.sha256" "/backup/restore/$name.sha256" --only-show-errors
    ( cd "$LOCAL_DIR/restore" && sha256sum -c "$name.sha256" )
    log "fetched: $LOCAL_DIR/restore/$name"
    exit 0 ;;
  restore)
    # ./backup.sh restore /var/backups/mengxiang15/restore/<file>.dump
    # Overwrites the database in DATABASE_URL. Stop app/worker first.
    file="$(readlink -f "${2:?usage: backup.sh restore <local .dump file>}")"
    [ -s "$file" ] || { echo "file not found: $file"; exit 1; }
    trap - ERR
    echo "This will OVERWRITE the database in DATABASE_URL with: $(basename "$file")"
    if [ "${3:-}" != "--yes" ]; then
      read -r -p 'Type RESTORE to continue: ' ans; [ "$ans" = "RESTORE" ] || { echo "cancelled"; exit 1; }
    fi
    docker run --rm "${net_args[@]}" -e PGURL -v "$(dirname "$file"):/restore:ro" "$PG_IMAGE" \
      sh -c 'pg_restore --dbname="$PGURL" --clean --if-exists --no-owner --no-privileges \
             --single-transaction --exit-on-error "/restore/$1"' sh "$(basename "$file")"
    log "restore OK from $(basename "$file")"
    exit 0 ;;
  ""|run) ;;
  *) sed -n '2,20p' "$0"; exit 1 ;;
esac

mkdir -p "$LOCAL_DIR"
chmod 700 "$LOCAL_DIR"

STAMP="$(date '+%Y%m%d-%H%M%S')"
NAME="mengxiang15-${STAMP}.dump"
FILE="$LOCAL_DIR/$NAME"
REMOTE_DIR="s3://$BACKUP_S3_BUCKET/$PREFIX/$(date '+%Y/%m')"

log "pg_dump -> $FILE"
docker run --rm "${net_args[@]}" -e PGURL \
  -v "$LOCAL_DIR:/backup" --user "$(id -u):$(id -g)" "$PG_IMAGE" \
  sh -c 'pg_dump --dbname="$PGURL" -Fc -Z 6 --no-owner --no-privileges -f "/backup/'"$NAME"'"'

[ -s "$FILE" ] || { alert "dump file is empty"; exit 1; }

log "verify dump (pg_restore --list)"
docker run --rm -v "$LOCAL_DIR:/backup:ro" "$PG_IMAGE" \
  pg_restore --list "/backup/$NAME" > /dev/null

( cd "$LOCAL_DIR" && sha256sum "$NAME" > "$NAME.sha256" )
SIZE="$(du -h "$FILE" | cut -f1)"

log "upload -> $REMOTE_DIR/$NAME ($SIZE)"
aws_cli s3 cp "/backup/$NAME" "$REMOTE_DIR/$NAME" --only-show-errors
aws_cli s3 cp "/backup/$NAME.sha256" "$REMOTE_DIR/$NAME.sha256" --only-show-errors

# ---- retention: remote (file names carry the date, so no date math on S3 metadata)
CUTOFF="$(date -d "-${RETENTION_DAYS} days" '+%Y%m%d')"
log "remote retention: deleting backups dated before $CUTOFF"
aws_cli s3 ls "s3://$BACKUP_S3_BUCKET/$PREFIX/" --recursive \
  | awk '{print $4}' \
  | while read -r key; do
      d="$(printf '%s' "$key" | sed -n 's/.*mengxiang15-\([0-9]\{8\}\)-[0-9]\{6\}\.dump.*/\1/p')"
      if [ -n "$d" ] && [ "$d" -lt "$CUTOFF" ]; then
        log "  delete $key"
        aws_cli s3 rm "s3://$BACKUP_S3_BUCKET/$key" --only-show-errors </dev/null
      fi
    done

# ---- retention: local (keep newest 3)
ls -1t "$LOCAL_DIR"/mengxiang15-*.dump 2>/dev/null | tail -n +4 | while read -r f; do
  rm -f "$f" "$f.sha256"
done

log "backup OK: $NAME ($SIZE)"
