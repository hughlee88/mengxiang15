# 배포·운영 안내 (deploy/)

> 대상: 개발·운영 담당. 사업자용 쉬운 안내는 `docs/owner-*.md`를 본다.
> 서버 구매 전 시험 운영(내 PC / Codespaces): `deploy/trial/`, 안내 `docs/trial-run.md`. 실제 서버에는 쓰지 않는다.
> 모든 리소스는 **네이버 클라우드 플랫폼(NCP) 한국 리전(KR)** 에 둔다. 계정 명의는 스키즈몰 주식회사.

## 1. 구성 한눈에 보기

```
고객 휴대폰 ──HTTPS──> [NCP 서버 1대 (Docker)]
                        ├─ caddy     : 80/443, 인증서 자동 발급·갱신, app으로 전달
                        ├─ app       : Next.js (standalone, node server.js), 포트 3000 (내부망 전용, 외부 공개 금지)
                        ├─ worker    : 같은 이미지, node dist/worker.js — 알림 발송·15분 재알림·번역 (profile "worker")
                        └─ postgres  : PostgreSQL 16 (profile "db") — 아래 2장 결정
                     │
                     ├─> NCP Object Storage (S3 호환) : 사진·동영상 (버킷 A), DB 백업 (버킷 B, 비공개)
                     ├─> NCP SENS : 카카오 알림톡
                     └─> NCP Cloud Outbound Mailer : 이메일
```

이식성(나중에 다른 클라우드로 옮길 수 있게) 원칙:
- 앱은 Docker 이미지 하나. 어느 서버든 `docker compose`로 똑같이 뜬다.
- DB는 표준 PostgreSQL 16. 옮길 때는 `pg_dump` → `pg_restore`.
- 파일 저장은 S3 호환 API만 쓴다(엔드포인트·키는 환경변수). AWS S3, Cloudflare R2 등으로 바꿀 때 값만 바꾼다.
- 알림(알림톡·이메일)은 앱 안에서 어댑터 뒤에 둔다. 공급자를 바꿔도 앱 로직은 그대로다.
- 레지스트리 주소도 변수(`vars.REGISTRY`)다. NCP Container Registry 대신 다른 레지스트리를 써도 된다.

## 2. 결정: 운영 DB는 "같은 서버의 PostgreSQL + 매일 외부 백업"으로 시작

| 기준 | 같은 서버 PostgreSQL (선택) | NCP Cloud DB for PostgreSQL (관리형) |
|---|---|---|
| 월 비용 | 서버 1대 비용에 포함 (추가는 디스크·백업 저장 용량 정도) | 서버와 별도로 DB 인스턴스 요금이 추가됨. 고가용성(이중화)을 켜면 더 늘어남 |
| 데이터 규모 | 매물 100건, 매장 50→200곳, 문의 수천 건 수준. 1대로 충분 | 이 규모에는 과한 편 |
| 백업 | `backup.sh`가 매일 Object Storage로 보냄 (30일 보관) | 자동 백업·시점 복구 제공 |
| 장애 대응 | 서버가 죽으면 앱·DB가 같이 멈춤. 백업에서 새 서버로 복구 | DB는 따로 살아 있음. 이중화 시 자동 전환 |
| 데이터 손실 범위 | 최악의 경우 마지막 백업 이후(최대 약 24시간) | 시점 복구 범위 내로 작음 |
| 이식성 | 표준 Postgres 그대로 | 표준 Postgres(덤프로 이전 가능) |

**이유**
1. 예산(월 20만~50만 원) 안에서 서버 + 스토리지 + 알림 + 메일 + 여유분을 확보하려면 DB 인스턴스를 따로 두지 않는 쪽이 안전하다. (정확한 금액은 3장 표를 공식 요금표로 채운 뒤 다시 확인한다.)
2. 데이터량이 작아 서버 1대의 Postgres로 성능 문제가 없다.
3. 전환 비용이 낮다. Cloud DB로 옮길 때는 `.env`의 `DATABASE_URL`을 바꾸고 `COMPOSE_PROFILES`에서 `db`를 빼고, 덤프를 복원하면 끝이다(4.6절).

**받아들이는 위험과 보완책**
- 최대 약 24시간치 데이터 손실 가능성 → 정산·계약 데이터가 쌓이는 W4 이후에는 백업 주기를 늘린다(예: 6시간마다 cron 한 줄 추가). 필요하면 NCP 서버 스토리지 스냅샷도 함께 쓴다(기능·요금 확인 필요).
- 서버 장애 시 앱·DB 동시 정지 → `restore.md` 절차로 새 서버에 복구. 복구 리허설을 W5 체크리스트에 넣었다.

**Cloud DB로 바꾸는 시점(재검토 조건)**: 아래 중 하나라도 해당하면 관리형으로 옮긴다.
- 공식 요금표로 계산한 "서버 + Cloud DB 최소 사양" 합계가 예산 안에 여유 있게 들어갈 때
- 사업자가 하루치 데이터 손실도 받아들일 수 없다고 판단할 때(특히 정산 기록)
- 운영 인력이 서버 DB 관리를 맡기 어려울 때

## 3. 비용 산정표 (금액은 공식 요금표 확인 후 기입)

> 금액은 추정하지 않는다. NCP 공식 요금 페이지(KR 리전, VAT 포함 여부 명시)에서 확인해 채운다.

| 항목 | 사양·수량 (안) | 월 금액 | 근거 |
|---|---|---|---|
| Server (VPC, KR) | 2vCPU / 8GB 메모리급 1대, Ubuntu LTS (동영상 변환 고려. 사양은 요금 확인 후 조정) | 공식 요금표 확인 필요 | |
| 서버 스토리지(디스크) | OS + Docker 이미지 + Postgres 데이터 (예: 100GB SSD) | 공식 요금표 확인 필요 | |
| 공인 IP | 1개 | 공식 요금표 확인 필요 | |
| 네트워크 송신(아웃바운드) 트래픽 | 동영상 시청량에 비례. 월 GB 추정 필요 | 공식 요금표 확인 필요 | |
| Object Storage 저장 용량 | 사진·동영상 (원본 + 변환본), DB 백업 30일분 | 공식 요금표 확인 필요 | |
| Object Storage 요청·전송 | GET/PUT 요청 수, 다운로드 트래픽 | 공식 요금표 확인 필요 | |
| Container Registry | 이미지 저장 (Object Storage 요금으로 과금되는지 확인 필요) | 공식 요금표 확인 필요 | |
| SENS 알림톡 | 문의 1건당 3명(운영자·중개사·통역원) + 15분 재알림. 월 건수 추정 필요 | 공식 요금표 확인 필요 | |
| SENS SMS (알림톡 실패 시 대체 발송, 선택) | | 공식 요금표 확인 필요 | |
| Cloud Outbound Mailer | 문의 1건당 3통 수준 | 공식 요금표 확인 필요 | |
| (선택) Cloud DB for PostgreSQL | 최소 사양, 단일/이중화 각각 | 공식 요금표 확인 필요 | 2장 재검토용 |
| (선택) CDN (예: NCP Global Edge 등) | 동영상 전송량이 커질 때 | 공식 요금표 확인 필요 | |
| (선택) 서버 스토리지 스냅샷 | 주 1회 등 | 공식 요금표 확인 필요 | |
| 도메인 | mengxiang15.com 연 1회 (월 환산) | 등록업체 요금 확인 필요 | |
| **합계** | | | 목표: 월 20만~50만 원 |

## 4. 서버 준비 (최초 1회)

### 4.1 NCP에서 만들 것 (사업자 계정 또는 위임받은 서브 계정)
1. VPC + Subnet(공인), Server 1대 (Ubuntu LTS), 공인 IP 연결
2. ACG(방화벽) 인바운드
   - 80/tcp, 443/tcp, 443/udp: 전체 허용
   - 22/tcp: SSH. GitHub Actions 실행 서버 IP가 매번 바뀌어 IP로 좁히기 어렵다. **비밀번호 로그인 금지 + 키 전용 + 배포 전용 사용자**로 운영한다. (더 좁히려면 배포를 서버에서 pull하는 방식으로 바꿀 수 있다.)
3. Object Storage 버킷 2개
   - `<이름>-media`: 사진·동영상. 공개 읽기 범위는 앱 설계에 맞춘다(원본은 비공개 권장)
   - `<이름>-db-backup`: **비공개**. DB 백업 전용
4. Container Registry 1개 (예: `mengxiang15`)
5. Sub Account 키 (docs/owner-02 참고)
   - 서버용: 레지스트리 pull + 미디어 버킷 읽기/쓰기 + 백업 버킷 쓰기
   - GitHub Actions용: 레지스트리 push만

### 4.2 서버 초기 설정
```bash
# (root) 시간대, 업데이트, Docker
timedatectl set-timezone Asia/Seoul
apt-get update && apt-get -y upgrade
curl -fsSL https://get.docker.com | sh          # 또는 Docker 공식 apt 저장소 절차

# 배포 전용 사용자
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy
install -d -o deploy -g deploy -m 750 /opt/mengxiang15
install -d -o deploy -g deploy -m 700 /var/backups/mengxiang15

# SSH: 비밀번호 로그인 끄기
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl reload ssh
```
`deploy` 사용자의 `~/.ssh/authorized_keys`에 **배포 전용** 공개키를 넣는다. 개인키는 GitHub 시크릿 `DEPLOY_SSH_KEY`에만 둔다.

### 4.3 환경 파일
```bash
sudo -iu deploy
cd /opt/mengxiang15
# 첫 배포 전에 deploy/ 파일을 한 번 복사해 둔다 (이후에는 deploy.yml이 자동 동기화)
cp .env.example .env && chmod 600 .env
vi .env          # 값 입력. 비밀값은 서버에서 직접 입력한다. 채팅·메일로 주고받지 않는다.
docker login <registry-name>.kr.ncr.ntruss.com   # 서버용 서브 계정 키로 1회 로그인
```
- `DATABASE_URL`의 비밀번호에 특수문자가 있으면 URL 인코딩한다(`@`→`%40` 등). Docker Compose는 `.env` 값의 `$`를 변수로 해석하므로, 비밀값은 영문·숫자만으로 길게 만든다(`openssl rand -hex 24`).

### 4.4 DNS
- `mengxiang15.com` A 레코드 → 서버 공인 IP, `www` A 레코드(또는 CNAME) → 같은 IP
- DNS가 반영되면 Caddy가 첫 요청 때 인증서를 자동 발급한다. 반영 전에는 발급이 실패하니 DNS 먼저.

### 4.5 백업 cron
```bash
sudo -iu deploy crontab -e
# 매일 04:10 (서버 시간대 Asia/Seoul)
10 4 * * * /opt/mengxiang15/backup.sh >> /opt/mengxiang15/backup.log 2>&1
# (W4 이후 권장) 6시간마다 추가
# 10 */6 * * * /opt/mengxiang15/backup.sh >> /opt/mengxiang15/backup.log 2>&1
```
- 30일 지난 백업은 스크립트가 지운다(`BACKUP_RETENTION_DAYS`).
- 백업 실패 알림을 받으려면 `.env`의 `BACKUP_ALERT_WEBHOOK`을 설정한다.
- 백업 목록: `./backup.sh list`. 복구 절차: `restore.md`.

### 4.6 Cloud DB for PostgreSQL로 옮길 때
1. Cloud DB(PostgreSQL 16, 같은 VPC) 생성, 앱용 DB·사용자 생성
2. 점검 공지 → `docker compose ... stop app worker`
3. `./backup.sh` 로 최신 덤프 생성 → `restore.md` 4장 절차로 새 DB에 복원
4. `.env`: `DATABASE_URL`을 Cloud DB 사설 엔드포인트로 변경, `COMPOSE_PROFILES`에서 `db` 제거
5. `./deploy.sh deploy <현재 태그>` → 정상 확인 후 로컬 postgres 볼륨은 일정 기간 보관 후 삭제

## 5. 배포 (main 반영 시 자동)

흐름: `main` push → **CI(lint·typecheck·test·build)** 통과 → 이미지 빌드 → 레지스트리에 `<git sha 12자리>` 태그로 push → SSH로 서버 접속 → `deploy.sh deploy <tag>`
- `deploy.sh`는 ① 이미지 pull ② DB 마이그레이션(`prisma migrate deploy`) ③ `docker compose up -d` ④ 헬스체크(`/api/health`) 순서로 진행한다.
- 헬스체크가 실패하면 **이전 태그로 자동 복귀**한다.
- 서버가 준비되기 전에는 동작하지 않는다. 저장소 변수 `DEPLOY_ENABLED`를 `true`로 바꿔야 켜진다.

GitHub 설정 (Settings → Secrets and variables → Actions)

| 종류 | 이름 | 값 |
|---|---|---|
| Variable | `DEPLOY_ENABLED` | `true` (서버 준비 후) |
| Variable | `REGISTRY` | `<registry-name>.kr.ncr.ntruss.com` (형식은 NCP 콘솔에서 확인 필요) |
| Variable | `IMAGE_NAME` | (선택) 기본 `mengxiang15` |
| Variable | `DEPLOY_PORT`, `DEPLOY_PATH` | (선택) 기본 `22`, `/opt/mengxiang15` |
| Secret | `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` | GitHub용 서브 계정 Access Key / Secret Key |
| Secret | `DEPLOY_HOST`, `DEPLOY_USER` | 서버 공인 IP, `deploy` |
| Secret | `DEPLOY_SSH_KEY` | 배포 전용 개인키 |
| Secret | `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 <서버IP>` 결과 (서버 콘솔에서 지문 대조) |

`production` 환경(Environment)을 만들고 시크릿을 거기에 두면, 필요 시 "승인 후 배포"를 켤 수 있다.

GitHub Pages(데모)는 이 워크플로와 무관하다. Pages는 기존처럼 main 브랜치 루트에서 배포된다.

## 6. 되돌리기(롤백)

이전 이미지는 레지스트리와 서버에 태그별로 남아 있다. 방법은 3가지다.

1. **자동**: 새 버전이 헬스체크에 실패하면 `deploy.sh`가 바로 이전 태그로 되돌린다.
2. **GitHub에서**: Actions → Deploy → Run workflow → `action: rollback` (tag 비우면 직전 버전, 특정 버전은 tag에 SHA 입력). `redeploy`는 지정 태그를 그대로 다시 배포한다.
3. **서버에서 직접**:
   ```bash
   cd /opt/mengxiang15
   ./deploy.sh status      # 현재/직전 태그
   ./deploy.sh history     # 최근 배포 태그 목록
   ./deploy.sh rollback    # 직전 태그로
   ./deploy.sh rollback 1a2b3c4d5e6f   # 특정 태그로
   ```

**주의: DB 마이그레이션은 자동으로 되돌리지 않는다.**
- 그래서 마이그레이션은 "이전 버전 앱도 새 스키마에서 동작"하도록 만든다(컬럼 추가 → 배포 → 나중에 정리하는 확장·축소 방식). 컬럼·테이블 삭제나 이름 변경은 별도 배포로 나눈다.
- 되돌릴 수 없는 마이그레이션을 배포하기 직전에는 `./backup.sh`를 수동 실행한다.
- 정말 스키마까지 되돌려야 하면 `restore.md`로 배포 직전 백업을 복원한다(그 이후 데이터는 사라지므로 최후 수단).

## 7. 로그

- 컨테이너 로그: Docker json-file, 컨테이너별 최대 20MB × 10개 순환. `docker compose ... logs -f app`
- 접속 로그: Caddy `/var/log/caddy/access.log` (볼륨 `caddy_logs`), 50MB 단위 순환, 최대 30개·1년.
- 개인정보처리시스템 접속기록(관리자가 개인정보를 조회·수정한 기록)은 앱 DB에 남기고 법정 기간 동안 보관한다. 보관 기간은 개인정보 안전성 확보조치 기준으로 확인 필요(최소 1년으로 알려져 있으나 확인 필요).

## 8. worker · 글꼴 · 업로드 (W2)

### 8.1 worker
- 앱과 같은 이미지에서 `node dist/worker.js`로 실행한다. 빌드 때 `npm run build:worker`(esbuild)가 `dist/worker.js`를 만들고, 패키지는 이미지의 운영용 `node_modules`에서 읽는다. `.env`도 앱과 같은 파일을 쓴다.
- `WORKER_INTERVAL_MS`(기본 30초)마다 한 번씩 번역 작업, 문의 15분 미응답 재알림, 알림 발송함(이메일·알림톡)을 처리한다.
- `.env`의 `COMPOSE_PROFILES`에 `worker`가 있어야 뜬다(기본 `db,worker`). 빠지면 알림이 전혀 나가지 않는다.
- 상태 확인: `docker compose --env-file .env --env-file release.env logs -f worker` (`[worker] start` 줄, 오류 시 `tick failed`)
- 종료 신호를 받으면 진행 중인 회차를 마치고 끝난다(최대 60초 대기). 여러 개 띄워도 작업이 겹치지 않는다.

### 8.2 QR 카드 PDF 글꼴
- 이미지에 `fonts-wqy-microhei`(중국어 간체 + 한글 TrueType)를 설치한다. 앱은 `/usr/share/fonts/truetype/wqy/wqy-microhei.ttc`를 자동으로 찾는다.
- 다른 글꼴을 쓰려면 `PDF_CJK_FONT_PATH`(+ .ttc면 `PDF_CJK_FONT_INDEX`). 글꼴이 없으면 PDF가 영문·숫자만 찍히고 로그에 `[qr] no CJK font found`가 남는다.
- ffmpeg/ffprobe, heif-convert도 이미지에 포함(8.5절).

### 8.3 업로드 크기·시간 (Caddyfile)
| 경로 | 최대 요청 크기 | 비고 |
|---|---|---|
| `PUT /api/listings/<id>/raw` (자료 원본 올리기) | 2100MiB | 원본 동영상 최대 2GiB(설정 `raw.maxBytes.video`). 앱이 먼저 친절한 413을 내도록 조금 크게 잡음 |
| 그 외 전부 | 210MiB | 매물 동영상(200MiB) + 여유 |
- 요청 본문은 Caddy가 모아 두지 않고 바로 앱으로 흘려보낸다. 느린 휴대폰 회선을 고려해 요청 읽기 한도는 2시간, 헤더 읽기는 15초.
- 관리자 설정에서 `raw.maxBytes.*`를 2GiB보다 키우면 `Caddyfile`의 `max_size`도 같이 올린다.
- 큰 파일이 서버를 거치면 서버 디스크·트래픽을 쓴다. 가능하면 미리 서명된 주소(`upload-url`)로 브라우저 → Object Storage 직접 업로드를 쓴다.

### 8.4 방문자 IP (X-Forwarded-For)
- 앱은 `X-Forwarded-For`의 첫 값을 방문자 IP로 쓴다(매장 QR 중복 집계, IP 해시).
- Caddy는 `trusted_proxies`를 설정하지 않으면 손님이 보낸 `X-Forwarded-For`를 무시하고 실제 접속 주소로 덮어쓴다. `X-Real-IP`도 지운다. 그래서 첫 값은 믿을 수 있다.
- 조건: **app 포트(3000)를 외부에 열지 않는다.** compose에서 `ports:`는 caddy에만 있다. 앱에 직접 접속할 수 있으면 IP를 위조할 수 있다.
- 나중에 NCP Load Balancer를 Caddy 앞에 두면 `Caddyfile`의 `(to_app)`에 `trusted_proxies static <LB 서브넷>`을 추가해야 한다.

### 8.5 미디어 처리 사양 (W3: 동영상 변환·HEIC)

**이미지에 들어 있는 도구** (경로는 이미지 기본값, 바꿀 때만 `.env`에 지정)
| 변수 | 기본값 | 용도 |
|---|---|---|
| `FFMPEG_PATH` | `/usr/bin/ffmpeg` | 동영상 변환(libx264 veryfast, 최대 1280×720), 사진 축소·썸네일 |
| `FFPROBE_PATH` | `/usr/bin/ffprobe` | 길이·해상도 검사 |
| `HEIF_CONVERT_PATH` | `/usr/bin/heif-convert` | 아이폰 HEIC 사진 → JPEG. Debian bookworm의 ffmpeg 5.1은 HEIC를 못 읽어서 필요(패키지 `libheif-examples`) |
| `MEDIA_TMP_DIR` | `/var/tmp/m15media` | 작업별 임시 폴더. `TMPDIR`도 같은 곳 |

- 이미지 빌드 중에 세 도구가 있는지 검사한다(없으면 빌드 실패).
- 확인: `docker compose --env-file .env --env-file release.env exec worker sh -c 'ffmpeg -version | head -1; heif-convert --version 2>&1 | head -1; df -h $MEDIA_TMP_DIR'`

**임시 공간**: 볼륨 `media_tmp_worker`(worker), `media_tmp_app`(app, HEIC·큰 사진 변환)을 서버 디스크에 둔다(메모리 tmpfs 아님).
- 동영상 1건에 원본(최대 2GiB) + 변환본이 동시에 생긴다. **worker 1개당 서버 디스크 여유 5GiB 이상**을 잡는다. 디스크 경보(80%)에 걸리지 않게 디스크 크기를 정한다.
- 작업이 강제 종료되면 `m15media-*`, `m15thumb-*`, `m15probe-*` 폴더가 남을 수 있다. 정리(2시간 지난 것만):
  ```bash
  docker compose --env-file .env --env-file release.env exec worker \
    find /var/tmp/m15media -mindepth 1 -maxdepth 1 -mmin +120 -exec rm -rf {} +
  ```
  (app도 같은 명령에서 `worker`만 `app`으로 바꿔 실행.) 스택을 내린 상태라면 볼륨을 지워도 된다: `docker volume rm mengxiang15_media_tmp_worker`.

**CPU·메모리 한도** (`.env`, compose의 worker에만 적용)
| 변수 | 기본 | 설명 |
|---|---|---|
| `WORKER_CPUS` | `1.5` | worker가 쓸 수 있는 CPU 상한. 서버 vCPU 수보다 크면 worker가 뜨지 않는다. 2vCPU 서버는 `1.0`, 4vCPU는 `1.5`~`2.5` |
| `WORKER_MEM_LIMIT` | `1536m` | 넘으면 worker가 재시작되고 그 작업은 다시 시도된다. 스왑 사용 안 함 |
- 그 밖에 worker는 CPU 우선순위가 app·postgres의 절반(`cpu_shares 512`)이고, ffmpeg는 `nice 10`으로 돈다. 동영상은 한 번에 1건씩 처리한다.

**측정값과 추정** (측정: 4vCPU 2.3GHz, 40초 1080p 원본 → 720p)
- 실측: 경과 약 9초, CPU 사용 약 21 CPU·초 → 원본 1초당 약 0.5 CPU·초.
- 추정(같은 CPU, 1080p 원본 기준, 실측 아님): `WORKER_CPUS=1.5`이면 40초 영상 약 14초, 5분 영상 약 2분. `WORKER_CPUS=1.0`(2vCPU 서버)이면 각각 약 21초, 약 3분.
- 4K·HEVC 원본은 디코딩 비용이 더 크다(측정 필요). 작업 시간 한도는 15분.
- 메모리는 측정하지 않았다. 첫 배포 후 큰 동영상을 변환하면서 `docker stats`로 worker 최대 사용량을 보고 `WORKER_MEM_LIMIT`을 조정한다.
- 서버 사양 제안: 동영상 변환이 잦으면 4vCPU / 8GB(`WORKER_CPUS=1.5`), 드물면 2vCPU / 8GB(`WORKER_CPUS=1.0`, 변환이 느려지는 것만 감수). 월 금액은 3장 표에서 공식 요금표로 비교 후 결정.

### 8.6 관리자 "DB 백업 내려받기" (pg_dump 클라이언트)

- 관리자 화면 `/admin/archive`의 "DB 백업 내려받기"는 app 컨테이너 안에서 `pg_dump -Fc`를 실행해 운영자 PC로 바로 내려보낸다(`src/server/ops/db-backup.ts`). 10분에 1번만 시작할 수 있고, 내려받을 때마다 개인정보 열람 기록·감사 로그가 남는다.
- `pg_dump`는 **DB 서버와 같은 주 버전(16) 이상**이어야 한다. Debian bookworm 기본 저장소는 15라서, 이미지는 공식 PGDG 저장소(apt.postgresql.org, 서명 키 확인)에서 `postgresql-client-16`만 설치한다(`--no-install-recommends`). 빌드 중 `pg_dump --version`이 16이 아니면 빌드가 실패한다.
- 경로: `PG_DUMP_PATH=/usr/lib/postgresql/16/bin/pg_dump`(이미지 기본값). Cloud DB를 17 등으로 올리면 Dockerfile의 `PG_CLIENT_MAJOR`, 검사(`grep ' 16\.'`), `PG_DUMP_PATH`를 같이 올린다.
- 클라이언트가 없으면 화면에 501 `PG_DUMP_MISSING`이 뜬다. 확인: `docker compose --env-file .env --env-file release.env exec app sh -c '$PG_DUMP_PATH --version'`
- 이 기능은 **매일 자동 백업(4.5절 `backup.sh`)을 대신하지 않는다.** `backup.sh`는 postgres 컨테이너의 pg_dump를 쓰므로 이 설정과 상관없다. 내려받은 파일은 `restore.md`와 같은 방법(`pg_restore`)으로 복원할 수 있다.
- 내려받은 파일에는 **모든 개인정보**가 들어 있다. 암호화된 저장소(BitLocker/FileVault 디스크, 암호 걸린 보관함)에만 두고, 메신저·메일로 보내지 않는다. 다 쓴 파일은 지운다.

## 9. 파일 목록

| 파일 | 역할 |
|---|---|
| `../Dockerfile` | 멀티 스테이지 빌드, Node 22, Next.js standalone + `dist/worker.js`, ffmpeg·heif-convert·한중 글꼴·PostgreSQL 16 클라이언트(pg_dump) 포함, non-root(node) 실행 |
| `docker-compose.yml` | app / worker(profile worker, CPU·메모리 한도) / caddy / postgres(profile db), 미디어 임시 볼륨 |
| `Caddyfile` | HTTPS 자동, www → 기본 도메인, 보안 헤더, 업로드 크기·시간, 접속 로그 |
| `.env.example` | 서버 `.env` 견본 (값은 서버에서만 입력) |
| `deploy.sh` | 서버에서 배포·롤백·상태 확인 |
| `backup.sh` | 매일 pg_dump → Object Storage, 30일 보관 |
| `restore.md` | 복구 절차 (한국어) |
| `../.github/workflows/ci.yml` | PR·main: lint, typecheck, test, build, build:worker, Docker 빌드 확인 |
| `../.github/workflows/deploy.yml` | main 반영 시 배포(DEPLOY_ENABLED일 때만), 수동 재배포·롤백 |
