#!/usr/bin/env bash
# Runs once when the codespace / dev container is created.
#   - media tools + CJK font (same packages as the production image)
#   - postgresql-client-16 (pg_dump for the admin DB backup download; PGDG repo)
#   - npm ci, prisma migrate deploy against the codespace's own PostgreSQL
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 미디어 도구·한중 글꼴 설치 (ffmpeg, heif-convert, fonts-wqy-microhei)"
sudo apt-get update -y
sudo apt-get install -y --no-install-recommends ffmpeg libheif-examples fonts-wqy-microhei

echo "== PostgreSQL 16 클라이언트 설치 (pg_dump, 관리자 'DB 백업 내려받기'용, 운영 이미지와 같은 PGDG 저장소)"
# bookworm 기본 저장소는 15 → 공식 PGDG 저장소(apt.postgresql.org)에서 16 고정
sudo install -d -m 0755 /usr/share/postgresql-common/pgdg
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  | sudo gpg --dearmor --yes -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" \
  | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
sudo apt-get update -y
sudo apt-get install -y --no-install-recommends postgresql-client-16
sudo rm -rf /var/lib/apt/lists/*
/usr/lib/postgresql/16/bin/pg_dump --version | grep ' 16\.'

echo "== npm ci"
npm ci --no-audit --no-fund

echo "== DB 마이그레이션"
for i in $(seq 1 10); do
  if npx --no-install prisma migrate deploy; then break; fi
  [ "$i" = 10 ] && { echo "migrate failed"; exit 1; }
  echo "DB 준비 대기 ($i/10)"; sleep 3
done

echo
echo "준비 완료. 시험 운영 시작:  bash deploy/trial/codespaces.sh --demo"
