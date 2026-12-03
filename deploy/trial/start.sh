#!/usr/bin/env bash
# 시험 운영 시작 (Mac / Linux)
#
#   ./start.sh          빌드 + 시작 + (운영자 계정이 없으면) 계정 만들기 + 접속 주소 안내
#   ./start.sh admin    운영자 계정을 하나 더 만들기
#
# 필요한 것: Docker Desktop (실행 중이어야 함)
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\n[오류] %s\n' "$*" >&2; exit 1; }
env_get() { grep -E "^$1=" .env 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"\r' || true; }

# 1) Docker 확인
command -v docker >/dev/null 2>&1 || die "Docker 가 없습니다. Docker Desktop 을 설치하세요: https://www.docker.com/products/docker-desktop/"
docker info >/dev/null 2>&1 || die "Docker 가 꺼져 있습니다. Docker Desktop 을 실행하고 고래 아이콘이 '실행 중'이 된 뒤 다시 시도하세요."

# 2) 설정 파일(.env) 준비
if [ ! -f .env ]; then
  say "설정 파일(.env) 만드는 중"
  secret="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  awk -v s="$secret" '/^IP_HASH_SECRET=/{print "IP_HASH_SECRET=" s; next} {print}' .env.example > .env
fi
if [ "$(env_get IP_HASH_SECRET)" = "CHANGE_ME" ] || [ -z "$(env_get IP_HASH_SECRET)" ]; then
  die ".env 의 IP_HASH_SECRET 이 비어 있습니다. .env 를 지우고 다시 실행하면 자동으로 채워집니다."
fi

port="$(env_get TRIAL_PORT)"; port="${port:-3000}"

# 3) 이 PC 의 와이파이(LAN) 주소 찾기
lan_ip=""
if command -v ipconfig >/dev/null 2>&1; then            # Mac
  lan_ip="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
fi
if [ -z "$lan_ip" ] && command -v hostname >/dev/null 2>&1; then   # Linux
  lan_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi

if [ -z "$(env_get APP_ORIGIN)" ] && [ -z "${APP_ORIGIN:-}" ]; then
  if [ -n "$lan_ip" ]; then export APP_ORIGIN="http://${lan_ip}:${port}"; else export APP_ORIGIN="http://localhost:${port}"; fi
fi
origin="${APP_ORIGIN:-$(env_get APP_ORIGIN)}"

# 4) 빌드 + 시작 (처음에는 10~20분 걸릴 수 있음)
say "프로그램을 만들고 시작합니다. 처음에는 오래 걸립니다(10~20분)."
docker compose up -d --build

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
admins="$(docker compose exec -T postgres psql -U "$db_user" -d "$db_name" -tAc "select count(*) from users where role='ADMIN'" 2>/dev/null | tr -d '[:space:]' || echo 0)"

extra=""
[ "${1:-}" = "admin" ] && extra="--force-additional"
if [ -n "$extra" ] || [ "${admins:-0}" = "0" ]; then
  say "운영자(관리자) 계정 만들기 — 이메일, 이름, 비밀번호(영문+숫자 10자 이상)를 물어봅니다"
  echo "   (비밀번호는 입력해도 화면에 보이지 않는 것이 정상입니다)"
  docker compose exec app sh -c \
    "if [ -f dist/admin-create.js ]; then exec node dist/admin-create.js $extra; else exec npm run --silent admin:create -- $extra; fi" \
    || echo "[안내] 운영자 계정을 만들지 못했습니다. 위 메시지를 확인하고 './start.sh admin' 으로 다시 시도하세요."
fi

# 7) 접속 주소 안내
say "시험 운영이 시작되었습니다"
echo "  이 PC 에서:        http://localhost:${port}"
echo "  운영자 화면:       http://localhost:${port}/admin"
if [ -n "$lan_ip" ]; then
  echo "  같은 와이파이 휴대폰: http://${lan_ip}:${port}"
fi
echo "  QR 코드에 들어가는 주소: ${origin}"
echo
echo "  데모 계정 목록 보기:  docker compose logs init"
echo "  멈추기:              docker compose stop"
echo "  다시 시작:           ./start.sh"
echo "  모두 지우기(주의):    docker compose down -v   (시험 데이터가 전부 삭제됩니다)"
