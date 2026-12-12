# W5 출시 직전 점검표 (2026-12-29 ~ 12-31)

> 표시: [ ] 미완료 / [x] 완료. 각 항목에 확인자·날짜를 적는다.
> 관련 문서: `deploy/README.md`, `deploy/restore.md`, `docs/owner-0*.md` (서버·첫 배포: `docs/owner-05-ncp-server.md`)

## 0. 시험 운영 (서버 구매 전, `docs/trial-run.md`)
- [ ] 내 PC 또는 Codespaces에서 시험 운영 1회 완료, `docs/trial-run.md` 4장 체크리스트 진행. 발견한 문제 목록 전달
- [ ] 시험 운영에는 실제 고객·실제 개인정보를 넣지 않았음 확인. 끝난 뒤 `docker compose down -v` 또는 codespace 삭제
- [ ] 시작 화면의 'QR 코드에 들어가는 주소'가 휴대폰에서 열림 확인 (틀리면 `deploy/trial/.env`의 `APP_ORIGIN`, `docs/trial-run.md` 1-4)
- [ ] 운영자 계정 → 데모 데이터 순서로 들어갔고 체험용 계정 목록을 보관함 (`docker compose exec app cat /app/storage/.trial-demo-accounts.txt`)
- [ ] 직원 계정에 가짜 휴대폰 번호를 넣고 `/admin/outbox`에 알림톡 내용이 쌓이는 것 확인 (`/admin/accounts`)
- [ ] 설정 → 기능 켜기/끄기에서 자동 번역 초안·통계·고객 마이페이지를 켜고 꺼 봄. **실제 서버 오픈 때 켤 기능을 사업자가 결정**하고 기록: ______
- [ ] Codespaces 포트를 공개로 바꿨다면 시험 후 codespace 중지·삭제
- [ ] 중국 접속 시험은 시험 운영으로 대신하지 않음 (8장은 서울 실제 서버에서)

## 1. 계정·소유권 (사업자)
- [ ] 도메인: 스키즈몰 주식회사 명의, 자동 연장·도메인 잠금 켬, 만료일 기록 (`docs/owner-01-domain.md`)
- [ ] NCP: 법인 계정, 메인 계정 2단계 인증, 결제 수단, 비용 알림 (`docs/owner-02-ncp-account.md`)
- [ ] 서브 계정: 결제 권한 없음, 사람 계정은 2단계 인증, 사용 안 하는 키 삭제
- [ ] 알림톡: 채널 비즈니스 인증 승인, 발신 프로필 등록, 템플릿 전부 승인 (`docs/owner-03-kakao-alimtalk.md`)
- [ ] GitHub 저장소 관리자에 사업자 계정 포함, 2단계 인증

## 1-1. 앱 설정값 (서버 `.env`, 관리자 설정)
- [ ] `APP_ORIGIN` = `https://mengxiang15.com` (실제 접속 주소와 정확히 같음, 끝에 `/` 없음). 다르면 로그인·저장 등 쓰기 요청이 거부됨
- [ ] `IP_HASH_SECRET` 실제 난수: `Server bootstrap`이 서버 안에서 생성(`Check ready`에 "IP_HASH_SECRET 설정됨"). 원본 `.env`를 사업자 비밀번호 관리 도구에 보관. 출시 후에는 바꾸지 않음
- [ ] `COMPOSE_PROFILES`에 `worker` 포함, `docker compose ... ps`에서 worker가 `running`, 로그에 `[worker] start`
- [ ] `EMAIL_DRIVER=ncp`, `KAKAO_DRIVER=ncp` 및 `NCP_*` 값 입력 (발송 준비 전에는 `none`)
- [ ] 알림톡 템플릿 **전부 승인** 확인 (`docs/alimtalk-templates.md` 목록과 SENS 콘솔 대조). 앱의 템플릿 코드와 승인된 코드가 일치
- [ ] `notify.channels`: 템플릿 승인 전 `["EMAIL"]` → 승인 후 `["EMAIL","KAKAO"]`로 변경. 이 설정은 **모든 알림에 한꺼번에** 적용되므로, `docs/alimtalk-templates.md` '등록할 템플릿 목록'의 **사용 중 템플릿이 하나도 빠짐없이 승인된 뒤에만** 카카오를 켭니다(2026-12-10 추가: `INQ_NEW_BROKER_V1`, `FIND_REQUEST_V2`, `TRAVEL_RESULT_NEEDED_V1`). 승인 안 된 템플릿의 알림톡은 발송 실패로 남습니다 (이 값은 관리자 화면에 칸이 없으므로 개발자에게 요청: 설정 API `/api/admin/settings/notify.channels`)
- [ ] QR 카드 PDF 1장 출력 → 중국어·한글이 깨지지 않음 (worker·app 로그에 `[qr] no CJK font found` 없음)
- [ ] 원본 동영상(1GB 이상) 업로드 1회 성공, 2GiB 초과 파일은 안내 메시지와 함께 거부
- [ ] 이미지에 미디어 도구 있음: worker에서 `ffmpeg -version`, `heif-convert --version` 실행 성공 (`deploy/README.md` 8.5)
- [ ] 아이폰 HEIC 사진 1장 올리기 → JPEG로 변환·썸네일 표시 (로그에 `heif-convert is not installed` 없음)
- [ ] 원본 동영상 1건 변환 완료(720p 재생 확인). 변환 중에도 사이트가 느려지지 않음. 소요 시간 기록: 원본 ____초 / 변환 ____초
- [ ] `WORKER_CPUS`가 서버 vCPU 수보다 작음 (2vCPU → 1.0, 4vCPU → 1.5), 변환 중 `docker stats`로 worker 메모리 최대치 확인 → `WORKER_MEM_LIMIT` 여유 있음. 기록: 최대 ______MiB
- [ ] 서버 디스크 여유가 worker 1개당 5GiB 이상 (`df -h`, 미디어 임시 볼륨 `media_tmp_worker`가 같은 디스크 사용)
- [ ] app 포트 3000이 외부에서 안 열림 (`curl -m5 http://<서버IP>:3000` 실패해야 정상)
- [ ] 실제 서버 `.env`에 `TRIAL_MODE`가 **없음** (`grep TRIAL_MODE .env` 결과 없음). 화면에 '시험 운영' 표시가 없음. `deploy/trial/`의 설정·볼륨을 실제 서버에 쓰지 않음
- [ ] 첫 운영자 계정은 워크플로 `Admin create`로 만들고(시크릿 `ADMIN_*` 사용 후 삭제), 첫 로그인 후 비밀번호 변경·사업자 비밀번호 관리 도구에 보관. 데모·개발용 계정(`@m15.local` 등)이 DB에 없음
- [ ] 워크플로 `Check ready`(출시 준비 점검) 결과에 실패 항목 없음
- [ ] (선택) 카카오 주소→좌표: developers.kakao.com 에서 REST API 키 발급 → 저장소 시크릿 `KAKAO_REST_API_KEY` → 워크플로 `Kakao geocode setup`(confirm=yes). `Check ready`에 "카카오 주소→좌표 키 설정됨". 미설정이면 직원이 좌표를 넣은 곳만 高德·百度 버튼이 나오고, 나머지는 네이버·카카오 주소 검색·주소 복사로 대체
- [ ] `STORAGE_DRIVER=local`, 저장소가 추가 디스크(`/opt/mengxiang15/data`)에 있음 (`Check ready`의 Disk space에 `findmnt` 결과가 나옴)

## 2. HTTPS·도메인
- [ ] `https://mengxiang15.com` 접속 시 자물쇠 표시, 인증서 발급자·만료일 확인
- [ ] `http://` → `https://` 자동 이동, `www.` → 기본 도메인 이동
- [ ] HSTS 헤더 확인 (`curl -sI https://mengxiang15.com | grep -i strict`)
- [ ] 인증서 만료 알림 메일 주소(`ACME_EMAIL`)가 회사 공용 메일
- [ ] 매장 QR 주소(`https://mengxiang15.com/?s=<코드>`)가 실제로 열리고 매장 코드가 기록됨
- [ ] 이메일 발송 도메인 인증(SPF·DKIM 등 TXT 레코드) 완료, 테스트 메일이 스팸함에 안 들어감

## 3. 백업·복구
- [ ] cron 등록 확인 (`/etc/cron.d/mengxiang15-backup`, 부트스트랩이 설치), `Check ready`의 Latest backup results에 최근 3일 `backup OK`·`storage backup OK`
- [ ] 버킷에 `db/`와 `storage/current/`가 있음. `storage/deleted/`의 30일 지난 날짜 폴더가 지워짐
- [ ] 백업 버킷이 **비공개**인지 확인 (브라우저에서 파일 주소 직접 열어 거부되는지)
- [ ] **복구 리허설 1회 완료**: `deploy/restore.md` 7장대로 임시 DB에 복원 → 테이블·최근 데이터 확인
  - 기록: 날짜 ______ / 사용 백업 ______ / 소요 시간 ______ / 확인자 ______
- [ ] 30일 지난 백업 자동 삭제 동작 확인 (백업 로그의 `remote retention` 줄)
- [ ] 백업 실패 알림(`BACKUP_ALERT_WEBHOOK`) 테스트 발송
- [ ] 정산 데이터 쌓이기 시작하면 백업 주기 6시간으로 늘릴지 결정 (`deploy/README.md` 2장)
- [ ] 파일 복구 리허설 1회: `./backup.sh fetch-storage` → 파일 몇 개 열어 보기 → 받은 폴더 삭제 (`deploy/restore.md` 8장)
- [ ] 백업 버킷 서버 측 암호화 옵션 사용 여부 확인·기록: ______ (`private/` 비공개 서류 사본이 들어감)
- [ ] **원본 보관(매월)**: 매월 첫 주에 `/admin/archive`에서 ZIP 내려받기 → PC 저장·열어 보기 확인 → 코드 입력 → 서버 원본 삭제 (`docs/trial-run.md` "원본 보관 · DB 백업"). 담당자 ______
  - PC 보관 위치(기기·폴더): ______ / 2차 사본 위치(외장 디스크 등): ______ / 보관 기간: ______
  - 계약서 사본·개인정보는 보관 대상이 아님(서버에만 남음)을 담당자가 알고 있음
- [ ] **관리자 DB 백업 파일 취급**: `/admin/archive`의 "DB 백업 내려받기" 파일(`m15-db-*.dump`)에는 개인정보 전체가 들어 있음 → 암호화된 디스크·보관함에만 저장, 메일·메신저 전송 금지, 용도가 끝나면 삭제. 받을 수 있는 사람(ADMIN) 명단: ______
- [ ] 운영 서버에서 "DB 백업 내려받기" 1회 성공 확인 (501 `PG_DUMP_MISSING`이면 이미지의 PostgreSQL 16 클라이언트 확인, `deploy/README.md` 8.6). 이 기능은 매일 자동 백업을 대신하지 않음

## 4. 배포·롤백
- [ ] `DEPLOY_ENABLED=true`, main 반영 → 자동 배포 성공 1회
- [ ] **롤백 연습 1회**: Actions → Deploy → `rollback` → 이전 버전으로 돌아감 → 다시 최신으로 `redeploy`
- [ ] 헬스체크 주소(`/api/health`)가 DB 연결까지 확인하는지
- [ ] GHCR 패키지 `mengxiang15` 공개(Public) 설정, 이미지에 비밀값 없음(`.dockerignore`)
- [ ] 서버 디스크 여유 확인 (`Check ready`의 Disk space), 오래된 이미지 정리 방법 숙지 (`docker image ls`, `docker image rm`), 남은 미디어 임시 폴더 정리 방법 숙지 (`deploy/README.md` 8.5)

## 5. 모니터링·가동 감시
- [ ] 외부 가동 감시(uptime) 1개 이상 설정: `https://mengxiang15.com/api/health` 를 1~5분 간격 확인, 장애 시 운영자 메일/카톡
  - 후보: NCP 자체 모니터링 서비스(예: Cloud Insight 등, 이름·요금 확인 필요) 또는 외부 무료 가동 감시 서비스
- [ ] 서버 CPU·메모리·디스크 경보 (디스크 80% 이상 시 알림)
- [ ] 동영상 변환 작업(worker) 실패가 쌓이면 운영자가 알 수 있는지 (관리자 화면 또는 알림)
- [ ] 문의 15분 미응답 재알림이 실제로 발송됨

## 6. 로그 보관
- [ ] 컨테이너 로그 순환 설정 적용 (`docker inspect <컨테이너> | grep -A3 LogConfig`)
- [ ] Caddy 접속 로그 순환·보관 (`deploy/Caddyfile`: 50MB × 30개, 최대 1년)
- [ ] 개인정보 접근 기록(관리자가 위챗 ID·연락처 조회)이 DB에 남는지 확인
- [ ] 개인정보처리시스템 접속기록 법정 보관 기간 확인 필요 (최소 1년으로 알려져 있음 — 확인 필요) 후 보관 정책 확정
- [ ] 로그에 비밀번호·PIN·API 키·전체 연락처가 찍히지 않는지 샘플 검사

## 7. 비밀값
- [ ] 저장소에 비밀값 없음: `git log -p | grep -iE "secret|password|access_key"` 결과 검토, `.env` 커밋 이력 없음
- [ ] 서버 `.env` 권한 600, 소유자 deploy
- [ ] `.env` 원본을 사업자 비밀번호 관리 도구에 보관 (서버 고장 시 복구용)
- [ ] GitHub 시크릿: 사용하는 것만 남김(`SERVER_HOST`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`). `SERVER_ROOT_PASSWORD`·`BOOTSTRAP_GH_TOKEN`·`ADMIN_*` 삭제, fine-grained 토큰 `m15-bootstrap` 삭제, 예전 `REGISTRY_*`·`DEPLOY_HOST` 삭제
- [ ] 개발 중 쓴 테스트 키·임시 계정 삭제, 운영용 키 새로 발급
- [ ] 서버 SSH: 비밀번호 로그인 꺼짐, root 원격 로그인 꺼짐 (`Server bootstrap` 실행 요약 "꺼짐")
- [ ] NCP ACG(방화벽): 80/443(+443/udp)과 22(키 전용) 외에는 닫힘, DB 포트(5432)·앱 포트(3000) 외부 비공개

## 8. 중국 접속 점검 (china-access)
- [ ] 페이지 소스·네트워크 요청에 Google 계열 주소 없음 (fonts.googleapis.com, gstatic, google-analytics, googletagmanager, recaptcha, maps.googleapis)
- [ ] 외부 CDN(jsdelivr, unpkg, cdnjs 등) 요청 없음. 글꼴·스크립트·이미지 모두 자체 도메인 또는 자체 Object Storage
- [ ] 사진·동영상 주소가 Object Storage(서울) 또는 자체 도메인. 중국 로밍 환경에서 재생 확인
- [ ] 실기기 테스트: 중국 통신사 유심 로밍(국내), 한국 유심, Wi-Fi 각각에서 첫 화면 표시 시간 기록
  - 기록: 환경 ______ / 첫 화면 ______초 / 동영상 시작 ______초
- [ ] 위챗 내장 브라우저에서 열림 (QR을 위챗으로 스캔하는 경우)
- [ ] 첫 화면 전송량 확인 (가볍게 유지). 동영상은 자동 재생 시 저해상도부터
- [ ] 인증서 체인이 중국 기기에서도 오류 없이 열림

## 9. 출시 당일
- [ ] 출시 직전 수동 백업 (`./backup.sh`)
- [ ] 출시 버전 태그 기록: ______ (롤백 기준점)
- [ ] 운영자·중개사·통역원에게 알림톡 테스트 1건씩 수신 확인
- [ ] 장애 시 연락 순서 정리 (사업자 ↔ 개발 담당), `deploy/README.md` 6장 롤백 절차 공유
