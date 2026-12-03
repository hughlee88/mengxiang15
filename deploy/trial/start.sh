#!/usr/bin/env bash
# 시험 운영 시작 (Mac / Linux)
#
#   ./start.sh          빌드 + 시작 + (운영자 계정이 없으면) 계정 만들기 + (TRIAL_DEMO=1 이면 처음 한 번) 데모 데이터 + 접속 주소 안내
#   ./start.sh admin    운영자 계정을 하나 더 만들기
#   ./start.sh demo     데모 데이터를 다시 넣기(이미 있는 것은 그대로 둠)
#
# 순서: DB 준비(init) → 프로그램 시작 → 운영자 계정 → 데모 데이터 → 주소 안내
#   데모 데이터는 운영자 계정이 있어야 들어갑니다. 데모 데이터가 실패해도 프로그램은 계속 켜져 있습니다.
#
# 필요한 것: Docker Desktop (실행 중이어야 함)
set -euo pipefail
cd "$(dirname "$0")"

mode="${1:-}"
case "$mode" in
  ""|admin|demo) ;;
  *) printf '알 수 없는 옵션: %s\n사용법: ./start.sh [admin|demo]\n' "$mode" >&2; exit 2 ;;
esac

say() { printf '\n== %s\n' "$*"; }
warn() { printf '\n[주의] %s\n' "$*" >&2; }
die() { printf '\n[오류] %s\n' "$*" >&2; exit 1; }
env_get() { grep -E "^$1=" .env 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"\r' || true; }
is_vpn_name() { printf '%s' "$1" | grep -qiE '^(utun|tun|tap|wg|ppp|ipsec|tailscale|zt)|vpn|wireguard|tailscale'; }
is_private_ip() { printf '%s' "$1" | grep -qE '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)'; }

# 1) Docker 확인
command -v docker >/dev/null 2>&1 || die "Docker 가 없습니다. Docker Desktop 을 설치하세요: https://www.docker.com/products/docker-desktop/"
docker info >/dev/null 2>&1 || die "Docker 가 꺼져 있습니다. Docker Desktop 을 실행하고 고래 아이콘이 '실행 중'이 된 뒤 다시 시도하세요."

# 2) 설정 파일(.env) 준비
if [ ! -f .env ]; then
  say "설정 파일(.env) 만드는 중"
  secret="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  tr -d '\r' < .env.example | awk -v s="$secret" '/^IP_HASH_SECRET=/{print "IP_HASH_SECRET=" s; next} {print}' > .env
fi
if [ "$(env_get IP_HASH_SECRET)" = "CHANGE_ME" ] || [ -z "$(env_get IP_HASH_SECRET)" ]; then
  die ".env 의 IP_HASH_SECRET 이 비어 있습니다. .env 를 지우고 다시 실행하면 자동으로 채워집니다."
fi

port="$(env_get TRIAL_PORT)"; port="${port:-3000}"

# 동영상 변환 CPU 상한: .env 에 값이 없으면 Docker 에 준 CPU 수에 맞춤(3개 이상 → 2.0, 그 밖 → 1.0)
if [ -z "$(env_get WORKER_CPUS)" ] && [ -z "${WORKER_CPUS:-}" ]; then
  ncpu="$(docker info --format '{{.NCPU}}' 2>/dev/null || echo 0)"
  case "$ncpu" in ''|*[!0-9]*) ncpu=0 ;; esac
  if [ "$ncpu" -ge 3 ]; then export WORKER_CPUS=2.0; else export WORKER_CPUS=1.0; fi
fi

# 3) 이 PC 의 와이파이(LAN) 주소 찾기
#    Mac:   기본 경로(인터넷으로 나가는 길)의 장치 → 그 장치의 주소. VPN 이면 다른 켜진 장치들을 차례로 확인
#    Linux: 인터넷으로 나갈 때 쓰는 주소(ip route get 1.1.1.1 의 src)
lan_ip=""
os_name="$(uname -s 2>/dev/null || echo unknown)"
if [ "$os_name" = "Darwin" ]; then
  def_if="$(route -n get default 2>/dev/null | awk '/interface:/{print $2; exit}' || true)"
  if [ -n "$def_if" ] && is_vpn_name "$def_if"; then
    warn "인터넷 연결이 VPN($def_if)을 거치고 있습니다. 휴대폰이 열 수 있는 와이파이 주소를 따로 찾습니다. 잘 안 되면 VPN 을 끄고 다시 실행하세요."
    def_if=""
  fi
  if [ -n "$def_if" ]; then lan_ip="$(ipconfig getifaddr "$def_if" 2>/dev/null || true)"; fi
  if [ -z "$lan_ip" ]; then
    for ifc in $(ifconfig -lu 2>/dev/null || true); do
      case "$ifc" in lo*|awdl*|llw*|bridge*|gif*|stf*|anpi*|ap*) continue ;; esac
      is_vpn_name "$ifc" && continue
      a="$(ipconfig getifaddr "$ifc" 2>/dev/null || true)"
      if [ -n "$a" ] && is_private_ip "$a"; then lan_ip="$a"; break; fi
    done
  fi
else
  if command -v ip >/dev/null 2>&1; then
    route_line="$(ip -4 route get 1.1.1.1 2>/dev/null | head -n 1 || true)"
    def_dev="$(printf '%s' "$route_line" | sed -n 's/.* dev \([^ ]*\).*/\1/p')"
    lan_ip="$(printf '%s' "$route_line" | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
    if [ -n "$def_dev" ] && is_vpn_name "$def_dev"; then
      warn "인터넷 연결이 VPN($def_dev)을 거치고 있습니다. 휴대폰이 열 수 있는 와이파이 주소를 따로 찾습니다. 잘 안 되면 VPN 을 끄고 다시 실행하세요."
      lan_ip=""
    fi
  fi
  if [ -z "$lan_ip" ] && command -v hostname >/dev/null 2>&1; then
    for a in $(hostname -I 2>/dev/null || true); do
      case "$a" in 172.17.*|172.18.*|172.19.*|*:*) continue ;; esac   # Docker 내부 주소, IPv6 제외
      if is_private_ip "$a"; then lan_ip="$a"; break; fi
    done
  fi
fi

if [ -z "$(env_get APP_ORIGIN)" ] && [ -z "${APP_ORIGIN:-}" ]; then
  if [ -n "$lan_ip" ]; then export APP_ORIGIN="http://${lan_ip}:${port}"; else export APP_ORIGIN="http://localhost:${port}"; fi
fi
origin="${APP_ORIGIN:-$(env_get APP_ORIGIN)}"

print_origin() {
  echo
  echo "  ************************************************************"
  echo "    QR 코드에 들어가는 주소: ${origin}"
  echo "  ************************************************************"
  case "$origin" in
    *localhost*|*127.0.0.1*)
      echo "  [주의] 이 주소는 이 PC 에서만 열립니다. 휴대폰으로 QR 을 찍어 보려면"
      echo "         PC 의 와이파이 주소를 찾지 못한 것이니 아래처럼 직접 적어 주세요." ;;
  esac
  echo "  주소가 틀렸으면(예: 휴대폰에서 안 열림) deploy/trial/.env 에"
  echo "    APP_ORIGIN=http://<이 PC 의 와이파이 주소>:${port}"
  echo "  처럼 적고 ./start.sh 를 다시 실행하세요. 비워 두면 자동으로 찾습니다."
}

say "이 PC 의 주소 확인"
print_origin

# 4) 빌드 + 시작 (처음에는 10~20분 걸릴 수 있음)
say "프로그램을 만들고 시작합니다. 처음에는 오래 걸립니다(10~20분)."
if ! docker compose up -d --build; then
  docker compose ps -a || true
  docker compose logs --tail=60 init || true
  die "시작하지 못했습니다. 'init' 에서 멈췄다면 DB 준비(마이그레이션) 문제입니다. 위 기록을 Claude Code 나 담당자에게 보여 주세요."
fi

# 5) 준비될 때까지 기다리기 (최대 5분)
say "준비될 때까지 기다리는 중"
ok=0
for _ in $(seq 1 60); do
  if curl -fsS -m 3 "http://localhost:${port}/api/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 5
done
if [ "$ok" != 1 ]; then
  docker compose ps -a
  docker compose logs --tail=60 init app
  die "5분 안에 준비되지 않았습니다. 위 기록을 Claude Code 나 담당자에게 보여 주세요."
fi

# 6) 운영자 계정
db_user="$(env_get POSTGRES_USER)"; db_user="${db_user:-m15trial}"
db_name="$(env_get POSTGRES_DB)"; db_name="${db_name:-m15trial}"
count_admins() {
  local n
  n="$(docker compose exec -T postgres psql -U "$db_user" -d "$db_name" -tAc "select count(*) from users where role='ADMIN'" 2>/dev/null | tr -d '[:space:]' || true)"
  case "$n" in ''|*[!0-9]*) echo "?" ;; *) echo "$n" ;; esac
}
admins="$(count_admins)"

extra=""
[ "$mode" = "admin" ] && extra="--force-additional"
if [ -n "$extra" ] || [ "$admins" = "0" ]; then
  say "운영자(관리자) 계정 만들기 — 이메일, 이름, 비밀번호(영문+숫자 10자 이상)를 물어봅니다"
  echo "   (비밀번호는 입력해도 화면에 보이지 않는 것이 정상입니다)"
  echo
  echo "   [알림톡 확인용 휴대폰 번호] 시험 운영에서는 알림톡이 실제로 가지 않고 /admin/outbox 에 쌓입니다."
  echo "   이때 휴대폰 번호가 있는 직원 계정 앞으로 간 알림톡만 보입니다. 다른 직원 계정도"
  echo "   운영자 화면 /admin/accounts 에서 번호를 넣어 두세요. 실제 번호 대신 010-0000-1234 같은"
  echo "   가짜 번호를 쓰면 됩니다(시험 운영은 아무것도 발송하지 않습니다)."
  admin_phone="${ADMIN_PHONE:-}"
  if [ -z "$admin_phone" ] && [ -t 0 ]; then
    read -r -p "   운영자 휴대폰 번호(가짜 번호 가능, 비워 두면 없음): " admin_phone || admin_phone=""
  fi
  admin_phone="$(printf '%s' "$admin_phone" | tr -d '\r' | sed 's/^ *//; s/ *$//')"
  if ! docker compose exec -e "ADMIN_PHONE=${admin_phone}" app node dist/admin-create.js $extra; then
    warn "운영자 계정을 만들지 못했습니다. 위 메시지를 확인하고 './start.sh admin' 으로 다시 시도하세요. (프로그램은 켜져 있습니다)"
  fi
  admins="$(count_admins)"
fi

# 7) 데모 데이터 (운영자 계정이 있어야 함, 처음 한 번만 / ./start.sh demo 는 다시 실행)
demo_flag="${TRIAL_DEMO:-$(env_get TRIAL_DEMO)}"
demo_marker=/app/storage/.trial-demo-done
demo_log=/app/storage/.trial-demo-accounts.txt
demo_state="off"
if [ "$mode" = "demo" ] || [ "$demo_flag" = "1" ]; then
  if [ "$mode" != "demo" ] && docker compose exec -T app test -f "$demo_marker" 2>/dev/null; then
    demo_state="done-before"
  elif [ "$admins" = "0" ]; then
    demo_state="no-admin"
    warn "운영자 계정이 없어서 데모 데이터를 넣지 않았습니다. './start.sh admin' 으로 운영자 계정을 만든 뒤 './start.sh demo' 를 실행하세요. (프로그램은 켜져 있습니다)"
  else
    say "데모 데이터 넣는 중 (예시 매물·매장·체험용 계정, 자동 번역·통계·마이페이지 기능 켜기)"
    echo "   아래에 나오는 체험용 계정과 비밀번호를 메모하세요."
    # 결과(계정 목록·한 번만 나오는 비밀번호)를 저장 공간에 남겨 두고 화면에도 보여 준다
    # (덧붙여 쓰므로 './start.sh demo' 로 다시 넣어도 처음 비밀번호 기록이 남는다)
    if docker compose exec -T app sh -c "out=/var/tmp/m15media/trial-demo.out; node dist/trial-demo.js > \$out 2>&1; rc=\$?; cat \$out; { echo \"--- \$(date)\"; cat \$out; } >> $demo_log; rm -f \$out; exit \$rc"; then
      docker compose exec -T app sh -c "date > $demo_marker" || true
      demo_state="ok"
    else
      demo_state="failed"
      warn "데모 데이터를 넣지 못했습니다. 위 메시지를 Claude Code 나 담당자에게 보여 주세요. 프로그램은 켜져 있으며 빈 상태로 써 볼 수 있습니다. 다시 시도: ./start.sh demo"
    fi
  fi
fi

# 8) 접속 주소 안내
say "시험 운영이 시작되었습니다"
echo "  이 PC 에서:           http://localhost:${port}"
echo "  운영자 화면:          http://localhost:${port}/admin"
echo "  직원 계정·휴대폰 번호: http://localhost:${port}/admin/accounts"
if [ -n "$lan_ip" ]; then
  echo "  같은 와이파이 휴대폰:  http://${lan_ip}:${port}"
fi
print_origin
echo
case "$demo_state" in
  ok|done-before) echo "  데모 계정 목록 다시 보기: docker compose exec app cat ${demo_log}" ;;
  failed|no-admin) echo "  데모 데이터: 아직 없음 → 문제 해결 후 ./start.sh demo" ;;
esac
echo "  동영상은 올린 뒤 변환에 몇 분 걸릴 수 있습니다(PC 성능에 따라 다름)."
echo "  멈추기:              docker compose stop"
echo "  다시 시작:           ./start.sh"
echo "  모두 지우기(주의):    docker compose down -v   (시험 데이터가 전부 삭제됩니다)"
