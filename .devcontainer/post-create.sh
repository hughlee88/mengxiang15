#!/usr/bin/env bash
# Runs once when the codespace / dev container is created.
#   - media tools + CJK font (same packages as the production image)
#   - npm ci, prisma migrate deploy against the codespace's own PostgreSQL
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 미디어 도구·한중 글꼴 설치 (ffmpeg, heif-convert, fonts-wqy-microhei)"
sudo apt-get update -y
sudo apt-get install -y --no-install-recommends ffmpeg libheif-examples fonts-wqy-microhei
sudo rm -rf /var/lib/apt/lists/*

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
