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
                        데이터: /opt/mengxiang15/data (추가 블록 스토리지 100GB)
                          ├─ storage/  사진·동영상·원본·비공개 서류 (STORAGE_DRIVER=local)
                          └─ postgres/ DB 파일
                     │
                     ├─> NCP Object Storage (S3 호환, 비공개 백업 버킷) : 매일 DB 덤프 + storage/ 증분 사본
                     │     (앱의 s3 저장 어댑터가 생기면(W5) 사진·동영상도 Object Storage로 옮긴다)
                     ├─> NCP SENS : 카카오 알림톡
                     └─> NCP Cloud Outbound Mailer : 이메일
```

이식성(나중에 다른 클라우드로 옮길 수 있게) 원칙:
- 앱은 Docker 이미지 하나. 어느 서버든 `docker compose`로 똑같이 뜬다.
- DB는 표준 PostgreSQL 16. 옮길 때는 `pg_dump` → `pg_restore`.
- 파일 저장은 S3 호환 API만 쓴다(엔드포인트·키는 환경변수). AWS S3, Cloudflare R2 등으로 바꿀 때 값만 바꾼다.
- 알림(알림톡·이메일)은 앱 안에서 어댑터 뒤에 둔다. 공급자를 바꿔도 앱 로직은 그대로다.
- 이미지 레지스트리는 기본 GitHub Container Registry(`ghcr.io/hughlee88/mengxiang15`, 워크플로의 `GITHUB_TOKEN`으로 push). 변수 `vars.REGISTRY`로 NCP Container Registry 등으로 바꿀 수 있다.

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
| 추가 블록 스토리지 | 100GB SSD (`/opt/mengxiang15/data`: DB + 사진·동영상) | 공식 요금표 확인 필요 | |
| 이미지 레지스트리 | GitHub Container Registry. 공개 패키지는 무료(비공개는 무료 용량 초과 시 과금 — GitHub 요금 정책 확인 필요) | 0원(공개 시) | |
| SENS 알림톡 | 문의 1건당 3명(운영자·중개사·통역원) + 15분 재알림. 월 건수 추정 필요 | 공식 요금표 확인 필요 | |
| SENS SMS (알림톡 실패 시 대체 발송, 선택) | | 공식 요금표 확인 필요 | |
| Cloud Outbound Mailer | 문의 1건당 3통 수준 | 공식 요금표 확인 필요 | |
| (선택) Cloud DB for PostgreSQL | 최소 사양, 단일/이중화 각각 | 공식 요금표 확인 필요 | 2장 재검토용 |
| (선택) CDN (예: NCP Global Edge 등) | 동영상 전송량이 커질 때 | 공식 요금표 확인 필요 | |
| (선택) 서버 스토리지 스냅샷 | 주 1회 등 | 공식 요금표 확인 필요 | |
| 도메인 | mengxiang15.com 연 1회 (월 환산) | 등록업체 요금 확인 필요 | |
| **합계** | | | 목표: 월 20만~50만 원 |

## 4. 서버 준비 (최초 1회) — 사람이 SSH 하지 않는다

사업자용 클릭 안내: `docs/owner-05-ncp-server.md`. 순서: NCP 콘솔(VPC·ACG·서버·추가 디스크·백업 버킷·백업 키) → GitHub Secrets/Variables → 가비아 DNS → 워크플로 `Server bootstrap` → `Deploy` → `Admin create` → `Check ready`.

### 4.1 NCP에서 만들 것 (사업자 계정 또는 `dev-ops` 서브 계정)
1. VPC + Public Subnet, Server 1대 (Ubuntu 22.04/24.04 LTS), 공인 IP, 반납 보호
2. ACG 인바운드: 80/tcp, 443/tcp, 443/udp, 22/tcp 전체 허용. 22는 GitHub 러너 IP가 매번 달라 좁힐 수 없음 → 부트스트랩이 **키 전용 + root 로그인 금지**로 잠근다. 5432·3000은 열지 않는다.
3. 추가 블록 스토리지 100GB SSD를 서버에 연결 (**부트스트랩 전에**)
4. Object Storage 비공개 백업 버킷 1개 (`BACKUP_S3_BUCKET`), 서버 측 암호화 옵션이 있으면 켬
5. 서브 계정 `backup-bot` (API 전용, Object Storage 권한만) Access Key
- NCP Container Registry, `ci-deploy` 서브 계정은 **필요 없다**(GHCR 사용).

### 4.2 서버 초기 설정: `.github/workflows/server-bootstrap.yml`
수동 실행(`confirm` = `확인`). 러너 → SSH → `deploy/server-bootstrap.sh setup` (root, 멱등):
- 시간대 Asia/Seoul, Docker Engine + compose plugin (Docker 공식 apt 저장소, 서명 키 지문 확인), ufw 22/80/443
- **추가 디스크**: 이미 `m15data` 라벨이 있으면 그 디스크를, 없으면 "파티션·파일시스템 서명 없는 10GB 이상 디스크가 정확히 1개"일 때만 ext4로 포맷해 `/opt/mengxiang15/data`에 연결(fstab UUID, `nofail`). 여러 개면 건너뛰고 변수 `DATA_DISK`를 요구. 이미 파일이 있는 폴더 위에는 연결하지 않는다. 연결되면 `docker.service`에 `RequiresMountsFor`를 걸고 `.data-disk` 표시 파일을 남겨, 디스크가 없을 때 Docker/`deploy.sh`가 빈 DB로 뜨지 않게 한다.
- 사용자 `deploy` (docker 그룹, 비밀번호 잠금, NOPASSWD sudo — docker 그룹이 이미 root와 같은 권한이라 실질 권한은 같고, root 로그인을 끈 뒤에도 부트스트랩을 다시 돌릴 수 있게 함), `authorized_keys`는 현재 배포 키 1개로 **교체**
- `/opt/mengxiang15`에 배포 파일, `data/storage`(uid 1000 = 이미지의 node), `data/postgres`
- `.env`가 없을 때만 `.env.example`로 생성: `POSTGRES_PASSWORD`·`IP_HASH_SECRET`을 **서버 안에서** `openssl rand`로 생성, `APP_ORIGIN=https://<DOMAIN>`, `NODE_ENV=production`, `STORAGE_DRIVER=local`, `EMAIL_DRIVER/KAKAO_DRIVER=none`, `TRIAL_MODE` 없음, `WORKER_CPUS`는 vCPU 수로 결정, 남은 `CHANGE_ME`는 빈 값. 이미 있으면 그대로 두고 백업 키·`ACME_EMAIL`만 갱신
- `/etc/cron.d/mengxiang15-backup` (매일 04:10 KST, deploy 사용자), logrotate, 백업 버킷 접속 확인(`backup.sh check`)

**배포 키를 GitHub에 넣는 방법 (결정)**
- 러너에서 ed25519 키쌍을 만들고 공개키만 서버에 설치, 개인키는 `gh secret set DEPLOY_SSH_KEY`로 저장소 시크릿에 바로 저장(로그 출력 없음). 호스트 키도 `DEPLOY_KNOWN_HOSTS`로 저장(최초 접속 시 ssh-keyscan으로 받은 값 = TOFU, 지문은 실행 요약에 표시).
- `GITHUB_TOKEN`은 시크릿을 쓸 수 없어, 사업자가 **1일 만료·이 저장소만·"Secrets: Read and write"만** 가진 fine-grained 토큰을 `BOOTSTRAP_GH_TOKEN`에 잠깐 넣고, 끝나면 시크릿과 토큰을 지운다.
- 고려한 대안: (a) 사업자가 PC에서 키 생성 → 터미널 작업이라 비개발자에게 어렵고 개인키가 PC에 남음. 지원은 한다(`DEPLOY_SSH_KEY`를 먼저 넣으면 토큰 없이 그 키를 씀; 이때 `DEPLOY_KNOWN_HOSTS`는 실행 요약에 나온 줄을 직접 넣음). (b) 배포 때마다 root 비밀번호로 접속 → 영구 root 비밀번호가 GitHub에 남고 비밀번호 SSH를 끌 수 없음 → 기각.
- **순서 안전장치**: 새 키로 deploy 접속 확인 → 시크릿 저장 성공 → 그 다음에만 `server-bootstrap.sh harden`(sshd drop-in `00-mengxiang15.conf`: `PermitRootLogin no`, `PasswordAuthentication no`, `sshd -t` 검사 후 reload) → 다시 deploy 접속 확인. 중간에 실패하면 root 로그인은 남겨 둔 채 멈추므로 재실행하면 된다. root 비밀번호 자체는 잠그지 않는다(NCP 웹 콘솔 비상 접속용).
- 재실행: `DEPLOY_SSH_KEY`로 deploy 접속(sudo)되면 root 자격 없이 동작.

### 4.3 환경 파일 (`/opt/mengxiang15/.env`)
- 부트스트랩이 만든다. 나중에 알림톡·메일 키(`NCP_*`, `*_DRIVER=ncp`)를 넣을 때는 개발 담당이 deploy 키로 접속해 수정하거나, 같은 방식(시크릿 → 워크플로)으로 넣는 작업을 추가한다.
- `.env` 원본(특히 `POSTGRES_PASSWORD`, `IP_HASH_SECRET`)은 서버 고장 대비로 사업자 비밀번호 관리 도구에도 보관한다(개발 담당이 화면 공유로 옮김). `IP_HASH_SECRET`은 바꾸지 않는다.
- Docker Compose는 `.env` 값의 `$`를 변수로 해석하므로 비밀값은 영문·숫자만(`openssl rand -hex`).

### 4.4 DNS
- 가비아 DNS: `@`, `www` A 레코드 → 서버 공인 IP (TTL 600). **DNS 먼저, 배포 나중.**
- DNS가 반영되면 Caddy가 첫 요청 때 Let's Encrypt 인증서를 자동 발급·갱신한다. 반영 전에는 발급이 실패하고 Caddy가 알아서 다시 시도한다.

### 4.5 백업 (`backup.sh`, cron 04:10 KST)
- DB: `pg_dump -Fc` → `s3://<버킷>/db/YYYY/MM/`, sha256 첨부, 30일 지난 것 삭제, 로컬 3개 보관
- 파일: `data/storage` → `s3://<버킷>/storage/current/` 증분 `aws s3 sync`. 서버에서 지워진 파일은 먼저 `storage/deleted/YYYYMMDD/`로 옮겨 30일 보관 후 삭제(실수 삭제 복구 + 지운 개인정보가 영원히 남지 않음). 미디어 파일은 한 번 쓰고 바꾸지 않는(키가 매번 새로움) 구조라 덮어쓰기 버전은 따로 남기지 않는다.
- `private/`(계약서 사본 등 비공개 서류)도 포함된다 → 백업 버킷은 반드시 비공개, 키는 `backup-bot`(Object Storage 전용), 버킷 서버 측 암호화가 제공되면 켠다(확인 필요). 클라이언트 측 암호화는 하지 않는다(복구 단순성 우선, 필요 시 재검토).
- 결과 확인: 워크플로 `Check ready`의 "Latest backup results"(`backup OK`, `storage backup OK`). 실패 알림은 `.env`의 `BACKUP_ALERT_WEBHOOK`.
- 수동: `./backup.sh`, `./backup.sh db`, `./backup.sh storage`, `./backup.sh check`, `./backup.sh list`. 복구: `restore.md`.
- (W4 이후 권장) 6시간마다: `/etc/cron.d/mengxiang15-backup`에 줄 추가.

### 4.6 Cloud DB for PostgreSQL로 옮길 때
1. Cloud DB(PostgreSQL 16, 같은 VPC) 생성, 앱용 DB·사용자 생성
2. 점검 공지 → `docker compose ... stop app worker`
3. `./backup.sh db` 로 최신 덤프 생성 → `restore.md` 4장 절차로 새 DB에 복원
4. `.env`: `DATABASE_URL`을 Cloud DB 사설 엔드포인트로 변경, `COMPOSE_PROFILES`에서 `db` 제거
5. `./deploy.sh deploy <현재 태그>` → 정상 확인 후 `data/postgres`는 일정 기간 보관 후 삭제

## 5. 배포 (main 반영 시 자동)

흐름: `main` push → **CI(lint·typecheck·test·build)** 통과 → 이미지 빌드 → `ghcr.io/hughlee88/mengxiang15:<git sha 12자리>` push(`GITHUB_TOKEN`, `packages: write`) → SSH(deploy 키) → `deploy.sh deploy <tag>` → `https://<DOMAIN>/api/health` 확인(경고만)
- 서버의 이미지 pull: 워크플로가 그 실행의 `GITHUB_TOKEN`(`packages: read`, 실행이 끝나면 만료) 또는 `GHCR_READ_TOKEN`을 SSH 표준입력으로 넘기고, `deploy.sh`가 임시 `DOCKER_CONFIG`에 로그인한 뒤 끝나면 지운다. 서버에 레지스트리 자격이 남지 않는다. 패키지를 Public으로 바꾸면 로그인 없이도 받는다(공개 저장소라 이미지 공개는 문제없음, 이미지에 비밀값 없음 — `.dockerignore`가 `.env*`, `*.pem`, `*.key`, `storage`, `data` 등 제외).
- `deploy.sh`는 ① 이미지 pull ② DB 마이그레이션(`prisma migrate deploy`) ③ `docker compose up -d` ④ 헬스체크(`/api/health`) 순서로 진행한다. 헬스체크가 실패하면 **이전 태그로 자동 복귀**한다.
- `release.env`에 `APP_TAG`와 `APP_IMAGE`를 같이 기록한다(.env의 `APP_IMAGE`보다 우선).
- 서버가 준비되기 전에는 동작하지 않는다. 저장소 변수 `DEPLOY_ENABLED`를 `true`로 바꿔야 켜진다.
- 첫 운영자 계정: 워크플로 `Admin create` (시크릿 `ADMIN_EMAIL`·`ADMIN_NAME`·`ADMIN_PHONE`·`ADMIN_INITIAL_PASSWORD` → SSH 표준입력 → 컨테이너 표준입력, `deploy.sh admin-create`). 공개 저장소라 실행 입력칸 대신 시크릿을 쓴다(로그에서 `***`로 가려짐). 생성 후 시크릿 삭제.
- 점검: 워크플로 `Check ready` (`deploy.sh status`, 디스크, 백업 결과, `node dist/check-ready.js`, 선택: 즉시 백업).
- **공개 저장소 주의**: Actions 로그는 누구나 본다. 워크플로·스크립트는 비밀값·개인정보를 출력하지 않는다. 배포 실패 시 `deploy.sh`가 새 컨테이너의 앱 로그 마지막 80줄을 출력하는데, 앱 로그에 개인정보를 남기지 않는 것이 전제다(`docs/ops-checklist.md` 6장 샘플 검사).

GitHub 설정 (Settings → Secrets and variables → Actions)

| 종류 | 이름 | 값 | 비고 |
|---|---|---|---|
| Secret | `SERVER_HOST` | 서버 공인 IP | 상시 |
| Secret | `SERVER_ROOT_PASSWORD` (또는 `SERVER_ROOT_KEY`) | NCP "관리자 비밀번호 확인" 값 (또는 root 로그인 가능한 개인키) | 부트스트랩 후 삭제 |
| Secret | `BOOTSTRAP_GH_TOKEN` | fine-grained PAT: 이 저장소만, Secrets read/write, 1일 | 부트스트랩 후 삭제 + 토큰 삭제 |
| Secret | `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | `backup-bot` 키 | 부트스트랩이 서버 `.env`로 옮김, 이후 삭제 가능 |
| Secret | `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` | (부트스트랩이 자동 저장) | 상시 |
| Secret | `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PHONE`(선택), `ADMIN_INITIAL_PASSWORD` | 첫 운영자 | `Admin create` 후 삭제 |
| Secret | `GHCR_READ_TOKEN` | (선택) read:packages 토큰 — 보통 불필요 | |
| Variable | `ACME_EMAIL` | 인증서 알림용 회사 메일 | 부트스트랩 필수 |
| Variable | `BACKUP_S3_BUCKET` | 백업 버킷 이름 | |
| Variable | `DEPLOY_ENABLED` | `true` (부트스트랩 후) | |
| Variable | (선택) `DOMAIN`, `DATA_DISK`, `REGISTRY`, `IMAGE_NAME`, `DEPLOY_USER`, `DEPLOY_PORT`, `DEPLOY_PATH` | 기본 `mengxiang15.com`, 자동, `ghcr.io/<owner>`, `mengxiang15`, `deploy`, `22`, `/opt/mengxiang15` | |

- 다른 레지스트리(`vars.REGISTRY`, 예: NCP Container Registry)를 쓰면 push용 `REGISTRY_USERNAME`/`REGISTRY_PASSWORD`, 서버 pull용 `REGISTRY_PULL_USERNAME`/`REGISTRY_PULL_PASSWORD` 시크릿을 넣는다.
- 예전 이름 `DEPLOY_HOST`도 `SERVER_HOST` 대신 읽는다. `DEPLOY_USER` 시크릿은 더 이상 쓰지 않는다(변수로 바뀜).
- 모든 서버 작업 워크플로는 `concurrency: deploy-production`을 공유해 동시에 돌지 않는다. `production` 환경(Environment)은 첫 실행 때 자동 생성되며, 필요 시 "승인 후 배포"를 켤 수 있다.

GitHub Pages(데모)는 이 워크플로와 무관하다. Pages는 기존처럼 main 브랜치 루트에서 배포된다.

## 6. 되돌리기(롤백)

이전 이미지는 레지스트리와 서버에 태그별로 남아 있다. 방법은 3가지다.

1. **자동**: 새 버전이 헬스체크에 실패하면 `deploy.sh`가 바로 이전 태그로 되돌린다.
2. **GitHub에서**: Actions → Deploy → Run workflow → `action: rollback` (tag 비우면 직전 버전, 특정 버전은 tag에 SHA 입력). `redeploy`는 지정 태그를 그대로 다시 배포한다.
3. **서버에서 직접** (개발 담당, deploy 키로 접속):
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
- 작은 서버(메모리 3.5GB 미만): 초기 설정이 2GB 스왑 파일을 만들고(이미 스왑이 있으면 그대로) 새 `.env`에 `WORKER_MEM_LIMIT=768m`을 넣는다. 2GB 미만이면 경고를 띄운다. 사양을 올린 뒤에는 `.env`의 `WORKER_MEM_LIMIT`을 직접 `1536m`로 되돌린다.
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
| `docker-compose.yml` | app / worker(profile worker, CPU·메모리 한도) / caddy / postgres(profile db), `./data/storage`·`./data/postgres` 바인드 마운트, 미디어 임시 볼륨 |
| `Caddyfile` | HTTPS 자동, www → 기본 도메인, 보안 헤더, 업로드 크기·시간, 접속 로그 |
| `.env.example` | 서버 `.env` 견본 (값은 서버에서만 입력) |
| `deploy.sh` | 서버에서 배포·롤백·상태 확인, `check-ready`, `admin-create`(표준입력) |
| `backup.sh` | 매일 pg_dump + `data/storage` 증분 동기화 → Object Storage, 30일 보관 |
| `server-bootstrap.sh` | 서버 초기 설정(멱등)·SSH 잠금. 워크플로가 root로 실행 |
| `restore.md` | 복구 절차 (한국어, DB·파일) |
| `../.github/workflows/ci.yml` | PR·main: lint, typecheck, test, build, build:worker, Docker 빌드 확인 |
| `../.github/workflows/deploy.yml` | main 반영 시 GHCR push + 배포(DEPLOY_ENABLED일 때만), 수동 재배포·롤백 |
| `../.github/workflows/server-bootstrap.yml` | 서버 초기 설정 (수동, `확인` 입력) |
| `../.github/workflows/admin-create.yml` | 첫 운영자 계정 (수동, 시크릿 입력) |
| `../.github/workflows/check-ready.yml` | 운영 상태·백업 결과·준비 점검 (수동) |
