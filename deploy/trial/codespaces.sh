#!/usr/bin/env bash
# 시험 운영 시작 (GitHub Codespaces 안에서 실행)
#
#   bash deploy/trial/codespaces.sh            빌드 + 시작
#   bash deploy/trial/codespaces.sh --demo     + 데모 데이터(처음 한 번)
#   bash deploy/trial/codespaces.sh --no-build 빌드 생략(코드가 그대로일 때 빠르게 재시작)
#
# 운영(production) 모드 + TRIAL_MODE=1 로 실행합니다. 카카오·이메일은 실제로
# 보내지 않고 /admin/outbox 에서 확인합니다. 멈추려면 Ctrl+C.
# 데이터는 이 codespace 안의 시험용 DB/폴더(storage/)에만 있습니다.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"

demo=0; build=1
for a in "$@"; do
  case "$a" in
    --demo) demo=1 ;;
    --no-build) build=0 ;;
    *) echo "알 수 없는 옵션: $a"; exit 2 ;;
  esac
done

if [ -n "${CODESPACE_NAME:-}" ] && [ -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]; then
  APP_ORIGIN="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
else
  echo "(Codespaces 가 아닌 곳에서 실행 중: http://localhost:3000 으로 설정합니다)"
  APP_ORIGIN="http://localhost:3000"
fi

if curl -fsS -m 2 http://localhost:3000 >/dev/null 2>&1; then
  echo "[오류] 3000번 포트를 이미 다른 프로그램(예: npm run dev)이 쓰고 있습니다. 그 터미널에서 Ctrl+C 로 멈춘 뒤 다시 실행하세요."
  exit 1
fi

mkdir -p "$ROOT/storage" /tmp/m15media
secret_file="$ROOT/storage/.trial-ip-hash-secret"
[ -s "$secret_file" ] || od -An -tx1 -N32 /dev/urandom | tr -d ' \n' > "$secret_file"

export APP_ORIGIN
export NODE_ENV=production TRIAL_MODE=1
export EMAIL_DRIVER=dev KAKAO_DRIVER=dev TRANSLATOR="${TRANSLATOR-dev}"
export STORAGE_DRIVER=local STORAGE_DIR="$ROOT/storage"
export IP_HASH_SECRET="$(cat "$secret_file")"
export MEDIA_TMP_DIR=/tmp/m15media TMPDIR=/tmp/m15media
export FFMPEG_PATH=/usr/bin/ffmpeg FFPROBE_PATH=/usr/bin/ffprobe HEIF_CONVERT_PATH=/usr/bin/heif-convert
export WORKER_INTERVAL_MS="${WORKER_INTERVAL_MS:-10000}"
export PORT=3000 HOSTNAME=0.0.0.0
: "${DATABASE_URL:?DATABASE_URL 이 없습니다 (.devcontainer/devcontainer.json 확인)}"

if [ "$build" = 1 ]; then
  echo "== 빌드 (5~10분)"
  npm run build
  npm run build:worker
  npm run build:scripts --if-present
  # standalone 서버가 정적 파일을 찾도록 복사
  mkdir -p .next/standalone/.next
  cp -a .next/static .next/standalone/.next/
  [ -d public ] && cp -a public .next/standalone/
fi

echo "== DB 마이그레이션"
npx --no-install prisma migrate deploy

if [ "$demo" = 1 ] && [ ! -f "$ROOT/storage/.trial-demo-done" ]; then
  echo "== 데모 데이터 넣기 (아래 계정 목록을 메모하세요)"
  npm run --silent trial:demo
  date > "$ROOT/storage/.trial-demo-done"
fi

echo "== 서버 시작"
node dist/worker.js > /tmp/m15-worker.log 2>&1 &
worker_pid=$!
node .next/standalone/server.js > /tmp/m15-app.log 2>&1 &
app_pid=$!
trap 'echo; echo "멈추는 중..."; kill $app_pid $worker_pid 2>/dev/null || true; wait 2>/dev/null || true' INT TERM EXIT

ok=0
for _ in $(seq 1 60); do
  if curl -fsS -m 3 http://localhost:3000/api/health >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
if [ "$ok" != 1 ]; then
  tail -n 40 /tmp/m15-app.log || true
  echo "[오류] 2분 안에 준비되지 않았습니다. 위 기록을 담당자나 Claude Code 에게 보여 주세요."
  exit 1
fi

# 운영자 계정이 없으면 만들기
admins="$(node -e '
  const { Client } = require("pg");
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  c.connect().then(() => c.query("select count(*)::int as n from users where role = $1", ["ADMIN"]))
   .then(r => { console.log(r.rows[0].n); return c.end(); })
   .catch(() => { console.log("?"); process.exit(0); });
')"
if [ "$admins" = "0" ]; then
  echo
  echo "== 운영자(관리자) 계정 만들기 — 이메일, 이름, 비밀번호(영문+숫자 10자 이상)를 물어봅니다"
  echo "   (비밀번호는 입력해도 화면에 보이지 않는 것이 정상입니다)"
  npm run --silent admin:create || echo "[안내] 운영자 계정을 만들지 못했습니다. 다른 터미널에서 'npm run admin:create' 로 다시 시도하세요."
fi

# 휴대폰에서 열 수 있게 포트를 공개(Public)로 시도
public_ok=0
if [ -n "${CODESPACE_NAME:-}" ] && command -v gh >/dev/null 2>&1; then
  gh codespace ports visibility 3000:public -c "$CODESPACE_NAME" >/dev/null 2>&1 && public_ok=1
fi

cat <<EOF

== 시험 운영이 시작되었습니다 (멈추기: Ctrl+C)
  접속 주소:    ${APP_ORIGIN}
  운영자 화면:  ${APP_ORIGIN}/admin
  기록 보기:    tail -f /tmp/m15-app.log /tmp/m15-worker.log
EOF
if [ "$public_ok" = 1 ]; then
  echo "  포트 3000 을 공개(Public)로 바꿨습니다. 휴대폰에서 위 주소를 바로 열 수 있습니다."
else
  cat <<'EOF'
  휴대폰에서 열려면 포트를 공개로 바꾸세요:
    아래쪽 '포트(PORTS)' 탭 -> 3000 줄에서 마우스 오른쪽 클릭
    -> '포트 표시 유형(Port Visibility)' -> '공개(Public)'
EOF
fi
cat <<'EOF'
  주의: 공개 상태에서는 주소를 아는 누구나 열 수 있습니다. 시험용 데이터만 쓰고,
        끝나면 Ctrl+C 로 멈추고 codespace 도 중지하세요.
EOF

wait $app_pid
