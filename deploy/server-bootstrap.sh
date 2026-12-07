#!/usr/bin/env bash
# deploy/server-bootstrap.sh — runs ON THE SERVER as root. Normally started by
# .github/workflows/server-bootstrap.yml (nobody needs to SSH in by hand).
#
#   server-bootstrap.sh setup <dir>   <dir> holds the deploy files + inputs.env
#   server-bootstrap.sh harden        turn off root login and password login for SSH
#                                     (only after the deploy key was verified)
#
# Idempotent: safe to run again. It never overwrites an existing
# /opt/mengxiang15/.env (only the backup keys / ACME_EMAIL are updated when given),
# never formats a disk that has a partition table or any filesystem signature,
# and never prints secrets.
#
# inputs.env (KEY=VALUE, one per line, written by the workflow, deleted afterwards):
#   DEPLOY_PUBKEY      ssh public key installed for the `deploy` user (required)
#   APP_IMAGE          e.g. ghcr.io/hughlee88/mengxiang15 (required; also kept in release.env by deploy.sh)
#   DOMAIN             e.g. mengxiang15.com (required)
#   ACME_EMAIL         certificate expiry notices (required for a new .env)
#   SSH_PORT           default 22
#   DATA_DISK          optional block device to use for /opt/mengxiang15/data (e.g. /dev/vdb);
#                      empty = auto-detect exactly one blank extra disk
#   DATA_DISK_WIPE     optional, one-time: the device name typed by the owner (e.g. /dev/vdb) to
#                      erase a NEW extra disk that the provider delivered with partitions on it.
#                      Refused for the root disk, a mounted/swap disk, or one that holds our data.
#   BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY   optional
set -Eeuo pipefail
umask 077

APP_DIR=/opt/mengxiang15
DATA_DIR=$APP_DIR/data
DEPLOY_USER=deploy
APP_UID=1000          # `node` user inside the app image (node:22-bookworm-slim)
DATA_LABEL=m15data
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

log()  { printf '[bootstrap %s] %s\n' "$(date '+%F %T')" "$*"; }
warn() { printf '::warning::%s\n' "$*"; }
die()  { printf '::error::%s\n' "$*"; exit 1; }
trap 'printf "::error::server-bootstrap.sh failed at line %s\n" "$LINENO"' ERR

[ "$(id -u)" = 0 ] || die "root 권한으로 실행해야 합니다."

# ---------------------------------------------------------------- inputs
declare -A IN=()
read_inputs() {
  local f="$1" line key val
  [ -f "$f" ] || die "inputs file missing: $f"
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    key="${line%%=*}"; val="${line#*=}"
    case "$key" in *[!A-Z0-9_]*|'') continue ;; esac
    IN[$key]="$val"
  done < "$f"
}
inp() { printf '%s' "${IN[$1]:-}"; }

# ---------------------------------------------------------------- .env helpers
# set_env FILE KEY VALUE — replace the first KEY= line (commented or not), drop duplicates, or append.
set_env() {
  local file="$1" key="$2" val="$3" tmp
  tmp="$(mktemp "$file.XXXX")"
  KEY="$key" VAL="$val" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VAL"]; done = 0 }
    {
      line = $0
      if (line ~ "^#? ?" k "=") {
        if (!done) { print k "=" v; done = 1 }
        next
      }
      print line
    }
    END { if (!done) print k "=" v }
  ' "$file" > "$tmp"
  cat "$tmp" > "$file"; rm -f "$tmp"
}
del_env() {
  local file="$1" key="$2" tmp
  tmp="$(mktemp "$file.XXXX")"
  grep -v -E "^${key}=" "$file" > "$tmp" || true
  cat "$tmp" > "$file"; rm -f "$tmp"
}
rand_hex() { openssl rand -hex "$1"; }

# ---------------------------------------------------------------- steps
check_os() {
  . /etc/os-release
  [ "${ID:-}" = ubuntu ] || die "Ubuntu 서버가 아닙니다 (${PRETTY_NAME:-unknown}). Ubuntu 22.04 또는 24.04 LTS로 만들어 주세요."
  case "${VERSION_ID:-}" in
    22.04|24.04) log "OS: $PRETTY_NAME" ;;
    *) warn "검증하지 않은 Ubuntu 버전: ${VERSION_ID:-?} (22.04/24.04 권장). 계속 진행합니다." ;;
  esac
}

# ---------------------------------------------------------------- small servers
# The cheapest NCP specs have 1-2GB RAM. Postgres + app + worker + Caddy need
# headroom, so on < 4GB: add a swap file (root disk) once and shrink the
# worker memory cap in a NEW .env. Never removes an existing swap.
MEM_MB=0
check_memory() {
  MEM_MB=$(( $(awk '/^MemTotal:/ {print $2}' /proc/meminfo) / 1024 ))
  log "memory: ${MEM_MB}MB, vCPU: $(nproc)"
  if [ "$MEM_MB" -lt 1800 ]; then
    warn "서버 메모리가 ${MEM_MB}MB 입니다. 2GB 미만이면 앱이 자주 멈출 수 있습니다. NCP 콘솔에서 서버 사양을 4GB 이상으로 올리는 것을 권장합니다."
  elif [ "$MEM_MB" -lt 3500 ]; then
    warn "서버 메모리가 ${MEM_MB}MB 입니다. 동작은 하지만 동영상 변환이 느리거나 실패할 수 있습니다. 매물이 늘면 사양 업그레이드를 권장합니다."
  fi
  if [ "$MEM_MB" -lt 3500 ] && ! swapon --noheadings --show=NAME | grep -q .; then
    if [ ! -f /swapfile ]; then
      log "creating 2GB swap file (small server)"
      fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
      chmod 600 /swapfile
      mkswap /swapfile >/dev/null
    fi
    swapon /swapfile 2>/dev/null || warn "swap 켜기 실패 (계속 진행)"
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
    sysctl -q -w vm.swappiness=10 || true
    echo 'vm.swappiness=10' > /etc/sysctl.d/90-mengxiang15-swap.conf
  fi
}

base_packages() {
  timedatectl set-timezone Asia/Seoul 2>/dev/null || ln -sf /usr/share/zoneinfo/Asia/Seoul /etc/localtime
  log "timezone: $(date +%Z) ($(cat /etc/timezone 2>/dev/null || echo Asia/Seoul))"
  apt-get update -q
  apt-get install -y -q --no-install-recommends ca-certificates curl gnupg ufw cron logrotate openssl e2fsprogs util-linux
  systemctl restart cron 2>/dev/null || true   # pick up the new timezone
}

install_docker() {
  if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
    log "docker already installed: $(docker --version)"
  else
    log "installing Docker Engine + compose plugin (official apt repository)"
    for p in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
      apt-get remove -y -q "$p" >/dev/null 2>&1 || true
    done
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    gpg --show-keys --with-colons /etc/apt/keyrings/docker.asc \
      | grep -q '^fpr:::::::::9DC858229FC7DD38854AE2D88D81803C0EBFCD88:' \
      || die "Docker apt signing key fingerprint mismatch"
    . /etc/os-release
    printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\n' \
      "$(dpkg --print-architecture)" "${UBUNTU_CODENAME:-$VERSION_CODENAME}" > /etc/apt/sources.list.d/docker.list
    chmod 644 /etc/apt/sources.list.d/docker.list
    apt-get update -q
    apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  systemctl enable --now docker >/dev/null
  docker compose version >/dev/null || die "docker compose plugin missing"
}

# Extra block storage -> /opt/mengxiang15/data (DB files + customer media).
# Formats ONLY a whole disk that has no partitions and no filesystem/RAID/LVM
# signature, and only when exactly one such disk exists (or DATA_DISK names it).
# A directory is "empty enough" to mount over when it holds no files at all
# (the skeleton storage/ and postgres/ dirs a previous run created are fine).
dir_has_files() { [ -n "$(find "$1" -mindepth 1 \( -type f -o -type l \) -print -quit 2>/dev/null)" ]; }

# fs_is_empty DEV FSTYPE — mount read-only in a temp dir; empty = nothing but lost+found.
fs_is_empty() {
  local dev="$1" fstype="$2" tmp rc=1
  tmp="$(mktemp -d)"
  if mount -o ro -t "$fstype" "$dev" "$tmp" 2>/dev/null; then
    if [ -z "$(find "$tmp" -mindepth 1 -maxdepth 1 ! -name lost+found -print -quit)" ]; then rc=0; fi
    umount "$tmp"
  fi
  rmdir "$tmp"
  return $rc
}

# wipe_new_disk DEV — owner-confirmed erase of a new extra disk (see DATA_DISK_WIPE).
wipe_new_disk() {
  local d="$1" p t tmp entries
  [[ "$d" =~ ^/dev/(vd|sd|xvd)[a-z]+$|^/dev/nvme[0-9]+n[0-9]+$ ]] || die "DATA_DISK_WIPE=$d 형식 오류 (예: /dev/vdb)"
  [ -b "$d" ] && [ "$(lsblk -dno TYPE "$d")" = disk ] || die "DATA_DISK_WIPE=$d 는 디스크가 아닙니다."
  if mountpoint -q "$DATA_DIR" && [ "$(lsblk -no PKNAME "$(findmnt -no SOURCE "$DATA_DIR")" 2>/dev/null)" = "${d#/dev/}" ]; then
    log "DATA_DISK_WIPE=$d: already our data disk — nothing erased"; return 0
  fi
  [ -z "$(lsblk -nro MOUNTPOINT "$d" | tr -d '[:space:]')" ] || die "DATA_DISK_WIPE=$d 는 사용 중(마운트됨)입니다. 지우지 않았습니다."
  if swapon --noheadings --show=NAME | grep -q "^$d"; then die "DATA_DISK_WIPE=$d 는 swap 으로 사용 중입니다."; fi
  for p in $(lsblk -nrpo NAME "$d"); do
    if [ "$(blkid -p -s LABEL -o value "$p" 2>/dev/null || true)" = "$DATA_LABEL" ]; then
      die "DATA_DISK_WIPE=$d 에 서비스 데이터 디스크 표시($DATA_LABEL)가 있습니다. 지우지 않았습니다."
    fi
  done
  for p in $(lsblk -nrpo NAME "$d"); do
    t="$(blkid -s TYPE -o value "$p" 2>/dev/null || true)"
    case "$t" in ext2|ext3|ext4|xfs) ;; *) continue ;; esac
    tmp="$(mktemp -d)"
    if mount -o ro -t "$t" "$p" "$tmp" 2>/dev/null; then
      entries="$(find "$tmp" -mindepth 1 -maxdepth 1 -printf '%f ' 2>/dev/null | head -c 300 || true)"
      log "  $p ($t) top-level: ${entries:-<empty>}"
      if [ -e "$tmp/postgres/PG_VERSION" ] || [ -d "$tmp/storage" ] || [ -e "$tmp/PG_VERSION" ]; then
        umount "$tmp"; rmdir "$tmp"
        die "DATA_DISK_WIPE=$d 의 $p 에 서비스 데이터(DB·사진 폴더)가 있습니다. 지우지 않았습니다."
      fi
      umount "$tmp"
    fi
    rmdir "$tmp"
  done
  log "erasing $d (owner confirmed with DATA_DISK_WIPE) and formatting as ext4 (label $DATA_LABEL)"
  for p in $(lsblk -nrpo NAME "$d" | tail -n +2 | sort -r); do wipefs -a -q "$p"; done
  wipefs -a -q "$d"
  udevadm settle 2>/dev/null || true
  mkfs.ext4 -q -F -L "$DATA_LABEL" -m 1 "$d"
  udevadm settle 2>/dev/null || true
}

mount_data_disk() {
  install -d -m 0755 "$APP_DIR"
  if mountpoint -q "$DATA_DIR"; then
    log "data disk already mounted at $DATA_DIR ($(findmnt -no SOURCE "$DATA_DIR"))"
    return 0
  fi
  # Device list for the run log (names/sizes/filesystem types only — nothing secret).
  log "block devices:"; lsblk -pno NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT | sed 's/^/    /'
  local dev="" fstype="ext4" want; want="$(inp DATA_DISK)"
  local wipe; wipe="$(inp DATA_DISK_WIPE)"
  if [ -n "$wipe" ]; then wipe_new_disk "$wipe"; fi
  local labeled; labeled="$(blkid -L "$DATA_LABEL" 2>/dev/null || true)"
  if [ -z "$labeled" ] && [ -n "$wipe" ] && [ "$(blkid -p -s LABEL -o value "$wipe" 2>/dev/null || true)" = "$DATA_LABEL" ]; then labeled="$wipe"; fi
  if [ -n "$labeled" ]; then
    dev="$labeled"; fstype="$(blkid -s TYPE -o value "$dev")"; log "found existing data disk (label $DATA_LABEL): $dev"
  else
    local cands=() d
    if [ -n "$want" ]; then
      [ -b "$want" ] || die "DATA_DISK=$want 는 디스크 장치가 아닙니다."
      cands=("$want")
    else
      while read -r d type size ro; do
        [ "$type" = disk ] && [ "$ro" = 0 ] || continue
        case "$d" in /dev/zram*|/dev/loop*|/dev/sr*|/dev/fd*) continue ;; esac
        [ "$size" -ge $((10 * 1024 * 1024 * 1024)) ] || continue
        cands+=("$d")
      done < <(lsblk -dpnbo NAME,TYPE,SIZE,RO)
    fi
    local blank=() reuse=() parts t
    for d in "${cands[@]}"; do
      # anything mounted on the disk or its partitions (root disk, swap...) -> skip
      if [ -n "$(lsblk -nro MOUNTPOINT "$d" | tr -d '[:space:]')" ]; then log "  skip $d: in use"; continue; fi
      if swapon --noheadings --show=NAME | grep -q "^$d"; then log "  skip $d: swap"; continue; fi
      parts="$(lsblk -nrpo NAME "$d" | tail -n +2)"
      if [ -z "$parts" ]; then
        if ! blkid -p "$d" >/dev/null 2>&1 && [ -z "$(wipefs -n "$d" 2>/dev/null | tail -n +2)" ]; then
          blank+=("$d"); continue
        fi
        t="$(blkid -s TYPE -o value "$d" 2>/dev/null || true)"
        case "$t" in
          ext4|xfs) if fs_is_empty "$d" "$t"; then reuse+=("$d:$t"); else log "  skip $d: $t filesystem with files"; fi ;;
          *) log "  skip $d: signature '${t:-unknown}'" ;;
        esac
      elif [ "$(printf '%s\n' "$parts" | wc -l)" -eq 1 ]; then
        # one partition holding an empty ext4/xfs (some providers pre-format)
        t="$(blkid -s TYPE -o value "$parts" 2>/dev/null || true)"
        case "$t" in
          ext4|xfs) if fs_is_empty "$parts" "$t"; then reuse+=("$parts:$t"); else log "  skip $d: $parts has files"; fi ;;
          *) log "  skip $d: partition $parts type '${t:-none}'" ;;
        esac
      else
        log "  skip $d: several partitions (새 디스크라면 Server bootstrap 실행 때 wipe_disk 칸에 $d 입력)"
      fi
    done
    local total=$(( ${#blank[@]} + ${#reuse[@]} ))
    if [ "$total" -eq 0 ]; then
      if [ -n "$want" ]; then die "DATA_DISK=$want 는 사용 중이거나 파일이 있는 디스크입니다. 포맷하지 않았습니다."; fi
      warn "추가 디스크(블록 스토리지)를 찾지 못했습니다. 데이터는 기본 디스크의 $DATA_DIR 에 저장합니다. (추가 디스크를 붙였다면 NCP 콘솔에서 '서버에 연결' 상태인지 확인 후 다시 실행. 위 'block devices' 목록을 개발 담당에게 전달)"
      install -d -m 0755 "$DATA_DIR"
      return 0
    fi
    if [ "$total" -gt 1 ]; then
      warn "사용할 수 있는 디스크가 여러 개입니다 (${blank[*]} ${reuse[*]}). 어느 것을 쓸지 몰라 연결하지 않았습니다. GitHub 변수 DATA_DISK 에 장치 이름(예: /dev/vdb)을 넣고 다시 실행하세요."
      install -d -m 0755 "$DATA_DIR"
      return 0
    fi
    if [ "${#blank[@]}" -eq 1 ]; then
      dev="${blank[0]}"
      log "formatting blank disk $dev as ext4 (label $DATA_LABEL)"
      mkfs.ext4 -q -L "$DATA_LABEL" -m 1 "$dev"
    else
      dev="${reuse[0]%%:*}"; fstype="${reuse[0]##*:}"
      log "using empty $fstype filesystem on $dev (not reformatted)"
    fi
  fi
  # Never hide existing files under a mount. Empty skeleton dirs are removed first.
  if [ -d "$DATA_DIR" ] && dir_has_files "$DATA_DIR"; then
    warn "$DATA_DIR 에 이미 파일이 있어 디스크($dev)를 그 위에 연결하지 않았습니다. 개발 담당에게 문의하세요."
    return 0
  fi
  if [ -d "$DATA_DIR" ]; then find "$DATA_DIR" -mindepth 1 -depth -type d -empty -delete; fi
  install -d -m 0755 "$DATA_DIR"
  local uuid; uuid="$(blkid -s UUID -o value "$dev")"
  [ -n "$uuid" ] || die "UUID of $dev not found"
  if ! grep -qE "[[:space:]]${DATA_DIR}[[:space:]]" /etc/fstab; then
    printf 'UUID=%s %s %s defaults,nofail,x-systemd.device-timeout=30s 0 2\n' "$uuid" "$DATA_DIR" "$fstype" >> /etc/fstab
  fi
  systemctl daemon-reload
  mount "$DATA_DIR"
  mountpoint -q "$DATA_DIR" || die "mount $DATA_DIR failed"
  log "data disk mounted: $dev -> $DATA_DIR ($(df -h --output=size "$DATA_DIR" | tail -1 | tr -d ' '))"
}

# If the data disk is in fstab, Docker must not start without it (otherwise
# postgres would initialise an empty database on the root disk after a reboot
# where the disk did not attach). deploy.sh checks the same marker.
guard_docker_on_mount() {
  if mountpoint -q "$DATA_DIR"; then
    install -d -m 0755 /etc/systemd/system/docker.service.d
    printf '[Unit]\nRequiresMountsFor=%s\n' "$DATA_DIR" > /etc/systemd/system/docker.service.d/10-mengxiang15-data.conf
    chmod 644 /etc/systemd/system/docker.service.d/10-mengxiang15-data.conf
    systemctl daemon-reload
    printf '%s\n' "$DATA_DIR" > "$APP_DIR/.data-disk"
    chmod 644 "$APP_DIR/.data-disk"
  fi
}

setup_user() {
  local pub; pub="$(inp DEPLOY_PUBKEY)"
  case "$pub" in ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*) ;; *) die "DEPLOY_PUBKEY 형식 오류" ;; esac
  if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
    useradd -m -s /bin/bash "$DEPLOY_USER"
    log "created user $DEPLOY_USER"
  fi
  passwd -l "$DEPLOY_USER" >/dev/null 2>&1 || true      # no password login, key only
  usermod -aG docker "$DEPLOY_USER"
  # The docker group already equals root on this host; passwordless sudo only
  # makes that explicit and lets later workflow runs (re-bootstrap) work after
  # root SSH login is disabled.
  printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$DEPLOY_USER" > /etc/sudoers.d/90-mengxiang15-deploy
  chmod 440 /etc/sudoers.d/90-mengxiang15-deploy
  visudo -cf /etc/sudoers.d/90-mengxiang15-deploy >/dev/null || { rm -f /etc/sudoers.d/90-mengxiang15-deploy; die "sudoers check failed"; }
  local home; home="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
  install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$home/.ssh"
  # Replace (not append): exactly one key = the current deploy key (rotation-safe).
  printf '%s\n' "$pub" > "$home/.ssh/authorized_keys"
  chown "$DEPLOY_USER:$DEPLOY_USER" "$home/.ssh/authorized_keys"
  chmod 600 "$home/.ssh/authorized_keys"
  log "deploy key installed for $DEPLOY_USER ($(ssh-keygen -lf "$home/.ssh/authorized_keys" | awk '{print $2}'))"
}

setup_firewall() {
  local port; port="$(inp SSH_PORT)"; port="${port:-22}"
  ufw allow "$port/tcp" >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw allow 443/udp >/dev/null
  ufw --force enable >/dev/null
  log "ufw: allow $port/tcp, 80/tcp, 443/tcp, 443/udp (NCP ACG must allow the same)"
}

setup_dirs_and_files() {
  local src="$1"
  install -d -m 0750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR"
  chmod 0755 "$DATA_DIR"
  # customer media / raw uploads / private documents (STORAGE_DIR in the app container)
  install -d -m 0750 -o "$APP_UID" -g "$APP_UID" "$DATA_DIR/storage"
  # PostgreSQL data (the postgres image chowns it to its own user on first start)
  install -d -m 0700 "$DATA_DIR/postgres"
  install -d -m 0700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /var/backups/mengxiang15
  local f
  for f in docker-compose.yml Caddyfile deploy.sh backup.sh .env.example restore.md server-bootstrap.sh; do
    [ -f "$src/$f" ] || die "missing deploy file: $f"
    install -m 0640 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$src/$f" "$APP_DIR/$f"
  done
  chmod 0750 "$APP_DIR/deploy.sh" "$APP_DIR/backup.sh" "$APP_DIR/server-bootstrap.sh"
  log "deploy files copied to $APP_DIR"
}

setup_env() {
  local env="$APP_DIR/.env" domain image acme
  domain="$(inp DOMAIN)"; image="$(inp APP_IMAGE)"; acme="$(inp ACME_EMAIL)"
  [[ "$domain" =~ ^[a-z0-9.-]+$ ]] || die "DOMAIN 형식 오류"
  [[ "$image" =~ ^[a-z0-9._/:-]+$ ]] || die "APP_IMAGE 형식 오류"
  if [ ! -f "$env" ]; then
    [[ "$acme" =~ ^[^@[:space:]]+@[^@[:space:]]+$ ]] || die "ACME_EMAIL(인증서 알림 메일 주소)이 없습니다. GitHub 변수 ACME_EMAIL 을 넣으세요."
    log "creating $env from .env.example with new random secrets"
    local tmp; tmp="$(mktemp "$APP_DIR/.env.new.XXXX")"
    {
      echo "# Generated by server-bootstrap.sh on $(date '+%F %T %Z'). Server only — never commit, never paste in chat."
      echo "# 알림 채널(이메일·알림톡) 켜기/끄기는 관리자 화면 설정 notify.channels 에서 한다. 계정·템플릿 승인 전에는 아래 *_DRIVER=none 그대로 둔다."
      cat "$APP_DIR/.env.example"
    } > "$tmp"
    local dbpw; dbpw="$(rand_hex 24)"
    set_env "$tmp" APP_IMAGE "$image"
    set_env "$tmp" COMPOSE_PROFILES "db,worker"
    set_env "$tmp" DOMAIN "$domain"
    set_env "$tmp" ACME_EMAIL "$acme"
    set_env "$tmp" NODE_ENV production
    set_env "$tmp" APP_ORIGIN "https://$domain"
    set_env "$tmp" POSTGRES_DB mengxiang15
    set_env "$tmp" POSTGRES_USER mengxiang15
    set_env "$tmp" POSTGRES_PASSWORD "$dbpw"
    set_env "$tmp" DATABASE_URL "postgresql://mengxiang15:${dbpw}@postgres:5432/mengxiang15?schema=public"
    set_env "$tmp" IP_HASH_SECRET "$(rand_hex 32)"
    set_env "$tmp" STORAGE_DRIVER local
    set_env "$tmp" EMAIL_DRIVER none
    set_env "$tmp" KAKAO_DRIVER none
    if [ "$(nproc)" -le 2 ]; then set_env "$tmp" WORKER_CPUS 1.0; else set_env "$tmp" WORKER_CPUS 1.5; fi
    if [ "$MEM_MB" -gt 0 ] && [ "$MEM_MB" -lt 3500 ]; then set_env "$tmp" WORKER_MEM_LIMIT 768m; fi
    # Any remaining CHANGE_ME placeholder becomes empty (filled later when the account exists).
    sed -i -E 's/^([A-Z0-9_]+)=@?CHANGE_ME[^[:space:]]*$/\1=/' "$tmp"
    del_env "$tmp" TRIAL_MODE
    unset dbpw
    install -m 0600 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$tmp" "$env"
    rm -f "$tmp"
  else
    log "$env exists — kept (only backup keys / ACME_EMAIL updated when given)"
    if [ -n "$acme" ]; then set_env "$env" ACME_EMAIL "$acme"; fi
    if grep -q '^TRIAL_MODE=' "$env"; then del_env "$env" TRIAL_MODE; warn "TRIAL_MODE 를 서버 .env 에서 지웠습니다 (운영 서버)."; fi
  fi
  local k v
  for k in BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do
    v="$(inp "$k")"
    if [ -n "$v" ]; then set_env "$env" "$k" "$v"; fi
  done
  chown "$DEPLOY_USER:$DEPLOY_USER" "$env"; chmod 600 "$env"
}

setup_cron() {
  cat > /etc/cron.d/mengxiang15-backup <<EOF
# mengxiang15 — daily DB dump + storage (media) sync to Object Storage. Server time zone: Asia/Seoul.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
10 4 * * * $DEPLOY_USER $APP_DIR/backup.sh >> $APP_DIR/backup.log 2>&1
EOF
  chmod 644 /etc/cron.d/mengxiang15-backup
  cat > /etc/logrotate.d/mengxiang15-backup <<EOF
$APP_DIR/backup.log {
  monthly
  rotate 12
  compress
  missingok
  notifempty
  su $DEPLOY_USER $DEPLOY_USER
  create 0640 $DEPLOY_USER $DEPLOY_USER
}
EOF
  chmod 644 /etc/logrotate.d/mengxiang15-backup
  log "backup cron installed: every day 04:10 KST"
}

check_backup_access() {
  if grep -qE '^BACKUP_S3_BUCKET=.+' "$APP_DIR/.env" && grep -qE '^BACKUP_S3_SECRET_ACCESS_KEY=.+' "$APP_DIR/.env"; then
    if (cd "$APP_DIR" && sudo -u "$DEPLOY_USER" ./backup.sh check); then
      log "backup bucket reachable"
    else
      warn "백업 버킷에 접속하지 못했습니다. 버킷 이름·백업용 API 키를 확인하세요 (docs/owner-05-ncp-server.md 5장)."
    fi
  else
    warn "백업 설정(BACKUP_S3_BUCKET / 키)이 아직 없습니다. 매일 백업이 실패로 기록됩니다. docs/owner-05-ncp-server.md 5장을 보고 넣은 뒤 이 작업을 다시 실행하세요."
  fi
}

harden_ssh() {
  local conf=/etc/ssh/sshd_config.d/00-mengxiang15.conf
  install -d -m 0755 /etc/ssh/sshd_config.d
  cat > "$conf" <<'EOF'
# mengxiang15: key-only SSH, no root login (set by server-bootstrap.sh harden).
# "00-" so it wins over later drop-ins such as 50-cloud-init.conf (first value wins).
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
EOF
  chmod 644 "$conf"
  if ! grep -qE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config; then
    warn "sshd_config 에 Include 줄이 없어 본문도 수정합니다."
    sed -i -E 's/^#?[[:space:]]*PermitRootLogin.*/PermitRootLogin no/; s/^#?[[:space:]]*PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
  fi
  sshd -t || { rm -f "$conf"; die "sshd config test failed; nothing changed"; }
  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || systemctl restart ssh
  local eff; eff="$(sshd -T 2>/dev/null | grep -Ei '^(permitrootlogin|passwordauthentication) ' | tr '\n' ' ')"
  log "sshd effective: $eff"
  case "$eff" in *"passwordauthentication no"*) ;; *) warn "비밀번호 로그인이 아직 켜져 있을 수 있습니다: $eff" ;; esac
  # The root password itself is NOT locked: it stays usable on the NCP web
  # console (emergency access) — only SSH login with it is off.
}

case "${1:-}" in
  setup)
    src="${2:?usage: server-bootstrap.sh setup <dir>}"
    read_inputs "$src/inputs.env"
    check_os
    check_memory
    base_packages
    install_docker
    mount_data_disk
    guard_docker_on_mount
    setup_user
    setup_firewall
    setup_dirs_and_files "$src"
    setup_env
    setup_cron
    check_backup_access
    log "setup done. disk: $(df -h --output=avail "$DATA_DIR" | tail -1 | tr -d ' ') free in $DATA_DIR"
    ;;
  harden)
    harden_ssh
    ;;
  *) sed -n '2,24p' "$0"; exit 1 ;;
esac
