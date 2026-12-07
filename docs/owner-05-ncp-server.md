# [사업자 안내 5] NCP 서버 만들기와 첫 배포 (클릭만으로)

> 누가: 스키즈몰 주식회사 담당자 (NCP 메인 계정 또는 `dev-ops` 서브 계정, GitHub 저장소 관리자)
> 걸리는 시간: 1~2시간 (DNS 반영 대기 시간은 빼고)
> 준비물: `docs/owner-01-domain.md`(도메인), `docs/owner-02-ncp-account.md`(NCP 법인 계정·결제·2단계 인증) 완료
> 화면의 메뉴 이름은 바뀔 수 있습니다. 비슷한 이름의 메뉴를 찾으면 됩니다. "(확인 필요)"는 화면에서 꼭 확인할 부분입니다.

## 이 안내로 하는 일

검은 화면(터미널)에 명령을 치는 일은 **없습니다.** 사업자는
1. NCP 콘솔에서 서버·디스크·저장소를 **클릭으로 만들고**,
2. 나온 값을 GitHub의 **Secrets / Variables 칸에 붙여 넣고**,
3. GitHub Actions에서 **버튼(Run workflow)** 을 순서대로 누릅니다.

서버 설치(Docker, 방화벽, 배포 계정, 설정 파일, 매일 백업)는 GitHub Actions의 자동 작업이 합니다. 비밀번호·키는 자동 작업이 서버 안에서 만들고, 화면이나 기록(로그)에 나오지 않습니다.

**전체 순서**

| 순서 | 할 일 | 장 |
|---|---|---|
| 1 | VPC·Subnet 만들기 (이미 있으면 건너뜀) | 1 |
| 2 | ACG(방화벽) 규칙 | 2 |
| 3 | 서버 만들기 + 인증키 + 관리자 비밀번호 확인 + 공인 IP | 3 |
| 4 | 추가 디스크(블록 스토리지) 100GB 붙이기 | 4 |
| 5 | 백업용 Object Storage 버킷 + 백업 전용 서브 계정 키 | 5 |
| 6 | GitHub Secrets / Variables 넣기 | 6 |
| 7 | 가비아 DNS: 도메인을 서버 IP로 연결 | 7 |
| 8 | 자동 작업 실행: 서버 초기 설정 → 배포 → 운영자 계정 → 점검 | 8 |
| 9 | 정리(임시 비밀값 삭제)와 Claude에게 알려 줄 것 | 9 |

**절대 하지 말 것**: 비밀번호·키·인증키(.pem) 내용을 카카오톡·메일·문서·**이 AI(Claude) 대화창**에 붙여 넣기. 값은 **GitHub Secrets 칸에만** 넣습니다.

---

## 1. VPC와 Subnet (네트워크)

NCP의 새 서버는 VPC 환경에서 만듭니다. 이미 VPC가 있으면 그것을 써도 됩니다.

1. NCP 콘솔 로그인 → 왼쪽 위 **리전이 `한국(KR)`**, 환경이 **VPC** 인지 확인합니다.
2. **Services → Networking → VPC → VPC Management → VPC 생성**
   - 이름: `m15-vpc` / IP 주소 범위: `10.0.0.0/16` → 생성
3. **Subnet Management → Subnet 생성**
   - 이름: `m15-public` / VPC: `m15-vpc` / IP 범위: `10.0.1.0/24`
   - 가용 Zone: `KR-1` 또는 `KR-2` (아무거나 하나)
   - Network ACL: 기본값 / **Internet Gateway 전용 여부: `Y (Public)`** ← 공인 IP를 붙이려면 Public 이어야 합니다
   - 용도: `일반` → 생성

## 2. ACG (서버 방화벽 규칙)

1. **Services → Compute → Server → ACG → ACG 생성**: 이름 `m15-acg`, VPC `m15-vpc`
2. 만든 ACG 선택 → **ACG 설정** → **Inbound 규칙** 에 아래 4줄을 추가하고 **적용**합니다.

| 프로토콜 | 접근 소스 | 허용 포트 | 메모 |
|---|---|---|---|
| TCP | `0.0.0.0/0` | `80` | HTTP (인증서 발급·https로 이동) |
| TCP | `0.0.0.0/0` | `443` | HTTPS |
| UDP | `0.0.0.0/0` | `443` | HTTP/3 (선택이지만 권장) |
| TCP | `0.0.0.0/0` | `22` | SSH — 아래 설명 참고 |

3. **Outbound 규칙**: 전체 허용(`0.0.0.0/0`, 모든 프로토콜)인지 확인합니다. 서버가 프로그램·인증서를 내려받아야 합니다(기본값인지 확인 필요).

**22번(SSH)을 전체에 여는 이유와 안전장치**
- 배포를 실행하는 GitHub 서버의 IP가 매번 바뀌어, 특정 IP만 허용할 수 없습니다.
- 대신 초기 설정 작업이 끝나면 **비밀번호 로그인과 root 로그인이 꺼지고**, GitHub에만 저장된 **배포 전용 키**로만 들어갈 수 있습니다. 비밀번호를 맞히는 공격은 통하지 않습니다.
- (선택) 접속 시도 차단 도구(fail2ban)는 키 전용 로그인에서는 꼭 필요하지 않습니다. 원하면 개발 담당에게 요청하세요.
- **5432(DB), 3000(앱) 포트는 절대 열지 않습니다.**

## 3. 서버 만들기

1. **Services → Compute → Server → 서버 생성**
2. **서버 이미지**: `Ubuntu Server 24.04 LTS` (없으면 `22.04 LTS`). 다른 운영체제는 고르지 않습니다.
3. **서버 사양**: ______ (사업자와 결정한 사양을 적어 둠. 참고: `deploy/README.md` 3장·8.5 — 동영상 변환이 잦으면 4vCPU/8GB, 드물면 2vCPU/8GB. 월 금액은 NCP 공식 요금표에서 확인)
   - 가장 저렴한 사양으로 시작해도 됩니다. 메모리가 4GB 미만이면 초기 설정 작업이 자동으로 보조 메모리(스왑)를 만들고 동영상 변환 메모리를 줄입니다. 2GB 미만이면 경고가 나오며, 그때는 사양 업그레이드를 권장합니다.
   - 요금제: 월요금제/시간요금제 중 선택(확인 필요). 기본 디스크(루트) 용량은 화면에 표시된 값 그대로 둡니다(보통 50GB, 확인 필요).
4. **네트워크**: VPC `m15-vpc`, Subnet `m15-public`
5. **공인 IP**: "새로운 공인 IP 할당" 같은 선택지가 있으면 고릅니다. 없으면 생성 후 6번에서 붙입니다.
6. **반납 보호**: 켭니다(실수로 서버를 지우는 것 방지, 메뉴 위치 확인 필요).
7. **서버 이름**: `m15-prod-1`
8. **인증키**: "새로운 인증키 생성" → 이름 `m15-prod-key` → **생성 및 저장** → `.pem` 파일이 내려받아집니다.
   - 이 파일은 **관리자 비밀번호를 확인할 때 한 번** 씁니다. 회사 비밀번호 관리 도구에 보관하고, 메일·메신저로 보내지 않습니다.
9. **ACG**: `m15-acg` 선택 → 최종 확인 → **서버 생성**. 상태가 `운영중`이 될 때까지 기다립니다(수 분).
10. **관리자(root) 비밀번호 확인**: 서버 목록에서 `m15-prod-1` 선택 → **서버 관리 및 설정 변경 → 관리자 비밀번호 확인** → 8번의 `.pem` 파일을 넣고 **비밀번호 확인**
    - 나온 비밀번호를 **복사해서 6장의 GitHub secret `SERVER_ROOT_PASSWORD` 에 바로 붙여 넣습니다.** 다른 곳에 적어 두지 않습니다.
    - 이 비밀번호는 초기 설정 때 한 번만 쓰이고, 설정이 끝나면 비밀번호로는 원격 접속이 막힙니다.
11. **공인 IP** (5번에서 못 붙였다면): **Server → Public IP → 공인 IP 신청** → 적용 서버 `m15-prod-1` → 신청. 나온 **공인 IP 주소**(예: `223.130.x.x`)를 적어 둡니다. 이 값은 비밀이 아닙니다.

## 4. 추가 디스크(블록 스토리지) 100GB

사진·동영상·서류 원본과 DB를 **기본 디스크와 분리된 디스크**에 둡니다. 서버를 새로 만들어도 이 디스크를 옮겨 붙이면 데이터가 그대로 있습니다.

1. **Server → Storage → 스토리지 생성**
   - 서버: `m15-prod-1` / 종류: SSD / 용량: `100` GB / 이름: `m15-data` → 생성
2. 상태가 `연결됨`(attached)이 되었는지 확인합니다.
3. **8장 초기 설정을 실행하기 전에** 붙여야 합니다. 초기 설정 작업이 비어 있는 디스크를 찾아 자동으로 준비(포맷·연결)합니다.
   - 비어 있지 않은 디스크(파티션·파일이 있는 디스크)는 절대 포맷하지 않습니다.
   - 초기 설정 후에 디스크를 붙이면 자동으로 연결되지 않습니다. 그때는 Claude에게 알려 주세요.
   - 빈 디스크가 2개 이상이면 어느 것을 쓸지 정할 수 없어 건너뜁니다(이때 GitHub 변수 `DATA_DISK`에 장치 이름을 넣으면 됨, Claude에게 문의).

## 5. 백업 저장소 (Object Storage) + 백업 전용 키

매일 새벽 4시 10분에 **DB 전체**와 **사진·동영상·비공개 서류 전체**가 이 버킷으로 복사됩니다. (DB 30일 보관, 서버에서 지운 파일은 30일 뒤 백업에서도 삭제)

### 5-1. 버킷 만들기
1. **Services → Storage → Object Storage → 이용 신청**(처음이면) → **Bucket Management → 버킷 생성**
2. 이름: `m15-backup-` 뒤에 회사만 아는 짧은 영문·숫자 (예: `m15-backup-7k2q`). 이름은 전 세계에서 하나뿐이어야 할 수 있습니다(확인 필요).
3. **공개 설정: 공개 안 함(비공개)** — 반드시.
4. **암호화**: 버킷 생성 화면이나 설정에 "암호화(서버 측 암호화)" 옵션이 있으면 **켭니다**(제공 여부·추가 요금 확인 필요). 비공개 서류 사본이 들어가는 버킷입니다.
5. 버전 관리·수명 주기 설정은 **켜지 않아도 됩니다**(보관 기간은 백업 프로그램이 관리).
6. 버킷 이름을 적어 둡니다 → 6장 변수 `BACKUP_S3_BUCKET`.

### 5-2. 백업 전용 서브 계정 키
1. **Services → Management & Governance → Sub Account → 서브 계정 생성**
   - 이름 `backup-bot` / **접근 유형: API Gateway 접근(API 전용)만**, 콘솔 로그인 끔
2. 만든 계정 → **정책** → **Object Storage 권한만** 추가 (예: 이름에 `OBJECT_STORAGE` 가 들어간 관리 정책. 가능하면 위 백업 버킷으로만 제한 — 지원 여부 확인 필요). 다른 서비스 권한은 주지 않습니다.
3. **인증키(Access Key) 생성** → Access Key ID 와 Secret Key 가 보입니다. Secret Key는 **이때 한 번만** 보입니다.
4. 바로 6장의 GitHub secrets `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` 에 붙여 넣습니다.

## 6. GitHub에 값 넣기

GitHub 저장소(`hughlee88/mengxiang15`) → **Settings → Secrets and variables → Actions**
- **Secrets** 탭: **New repository secret** → 이름·값 입력 → Add secret
- **Variables** 탭: **New repository variable** → 이름·값 입력 → Add variable
- 이름은 아래 표와 **글자 하나까지 똑같이**(대문자·밑줄) 넣습니다. 넣은 Secret 값은 다시 볼 수 없습니다(정상).

### 6-1. 지금 넣을 것

| 종류 | 이름 | 값 | 언제 지움 |
|---|---|---|---|
| Secret | `SERVER_HOST` | 서버 공인 IP (3장 11번) | 계속 둠 |
| Secret | `SERVER_ROOT_PASSWORD` | 3장 10번의 관리자 비밀번호 | **초기 설정 성공 직후 삭제** |
| Secret | `BOOTSTRAP_GH_TOKEN` | 6-2의 1일짜리 GitHub 토큰 | **초기 설정 성공 직후 삭제** |
| Secret | `BACKUP_S3_ACCESS_KEY_ID` | 5-2의 Access Key ID | 초기 설정 후 삭제해도 됨(서버에 저장됨) |
| Secret | `BACKUP_S3_SECRET_ACCESS_KEY` | 5-2의 Secret Key | 초기 설정 후 삭제해도 됨 |
| Variable | `ACME_EMAIL` | 인증서 만료 알림 받을 **회사 공용 메일** | 계속 둠 |
| Variable | `BACKUP_S3_BUCKET` | 5-1의 버킷 이름 | 계속 둠 |

- `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` 는 **자동으로 생깁니다.** 직접 만들거나 지우지 마세요.
- 예전 안내의 `REGISTRY_USERNAME`, `REGISTRY_PASSWORD`, `DEPLOY_HOST`, `DEPLOY_USER` 는 **필요 없습니다**(있으면 지워도 됨).
- 도메인이 `mengxiang15.com` 이 아니면 Variable `DOMAIN` 에 도메인을 넣습니다(보통 불필요).

### 6-2. `BOOTSTRAP_GH_TOKEN` 만들기 (1일짜리, 이 저장소의 Secrets 쓰기만)

왜 필요한가: 초기 설정 작업이 만든 **배포 전용 키**를 사람 손을 거치지 않고 GitHub Secrets에 바로 넣기 위해서입니다. GitHub 기본 권한으로는 Secrets를 쓸 수 없어, 하루짜리 좁은 권한 토큰을 잠깐 씁니다.

1. GitHub 오른쪽 위 프로필 사진 → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
2. Token name: `m15-bootstrap` / **Expiration: 1 day**(또는 가장 짧은 값) 
3. Resource owner: 저장소 주인 계정 / **Repository access: Only select repositories → `mengxiang15`** 만 선택
4. **Permissions → Repository permissions → Secrets: `Read and write`** (다른 권한은 건드리지 않음. Metadata 읽기는 자동으로 붙습니다)
5. **Generate token** → 나온 값(`github_pat_...`)을 복사해 Secret `BOOTSTRAP_GH_TOKEN` 에 붙여 넣습니다. 다른 곳에 저장하지 않습니다.

### 6-3. 나중에(8장 중간에) 넣을 것

| 종류 | 이름 | 값 | 언제 지움 |
|---|---|---|---|
| Variable | `DEPLOY_ENABLED` | `true` | 계속 둠 (자동 배포 스위치) |
| Secret | `ADMIN_EMAIL` | 첫 운영자 로그인 이메일 | 운영자 계정 생성 직후 삭제 |
| Secret | `ADMIN_NAME` | 운영자 이름 | 〃 |
| Secret | `ADMIN_PHONE` | (선택) 운영자 휴대폰 번호 — 알림톡 시험용 | 〃 |
| Secret | `ADMIN_INITIAL_PASSWORD` | 첫 비밀번호: 10자 이상, 영문+숫자, 이메일 아이디 포함 불가 | 〃 |

운영자 정보를 실행 화면 입력칸이 아니라 Secrets에 넣는 이유: 이 저장소는 **공개 저장소**라 실행 기록을 누구나 볼 수 있습니다. Secrets 값은 기록에 `***`로 가려집니다.

## 7. 가비아 DNS: 도메인을 서버에 연결

**배포보다 먼저** 합니다. 도메인이 서버를 가리켜야 서버가 https 인증서를 자동으로 받을 수 있습니다.

1. 가비아 로그인 → **My가비아 → 서비스 관리 → 도메인** → `mengxiang15.com` 의 **관리** → **DNS 정보 / DNS 관리** → **DNS 설정**(메뉴 이름은 바뀔 수 있습니다)
2. 네임서버가 가비아 기본값인지 확인합니다(지금 그렇게 되어 있음).
3. **레코드 추가** 두 줄:

| 타입 | 호스트 | 값/위치 | TTL |
|---|---|---|---|
| A | `@` | 서버 공인 IP | 600 |
| A | `www` | 서버 공인 IP | 600 |

4. 같은 호스트(`@`, `www`)에 예전 A·CNAME 레코드(주차 페이지 등)가 있으면 지웁니다. **MX·TXT(메일 관련) 레코드는 건드리지 않습니다.**
5. **저장**. 반영에 보통 10분~몇 시간 걸립니다. 기다리는 동안 8-1(초기 설정)을 해도 됩니다.

## 8. 자동 작업 실행 (순서대로)

GitHub 저장소 → **Actions** 탭 → 왼쪽 목록에서 작업 이름 클릭 → 오른쪽 **Run workflow** → 입력 → 초록 **Run workflow** 버튼.
실행이 끝나면 초록 체크(성공) 또는 빨간 X(실패)가 뜹니다. 실패하면 그 실행을 눌러 빨간 줄의 **한국어 안내**를 확인하고, 해결이 안 되면 9장대로 Claude에게 알려 주세요.

### 8-1. Server bootstrap (서버 초기 설정) — 약 5~10분
1. **Server bootstrap (서버 초기 설정)** → Run workflow
2. `confirm` 칸에 **`확인`** 입력, `harden_ssh` 는 체크된 그대로 → Run workflow
3. 성공하면 실행 화면 아래 **Summary** 에 "서버 초기 설정 완료"와 다음 할 일이 나옵니다.
4. **바로 정리**:
   - Secrets 에서 **`SERVER_ROOT_PASSWORD`**, **`BOOTSTRAP_GH_TOKEN`** 삭제
   - GitHub → Settings → Developer settings → Fine-grained tokens → `m15-bootstrap` → **Delete**
   - (선택) `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` 삭제 — 서버에 이미 저장되었습니다. 나중에 백업 키를 바꿀 때는 새 키를 다시 넣고 이 작업을 다시 실행합니다.
   - Secrets 목록에 `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` 가 새로 생긴 것을 확인합니다.
- 이 작업은 다시 실행해도 안전합니다(이미 된 부분은 건너뜀, 서버 설정 파일 `.env`는 덮어쓰지 않음).
- Summary에 "백업 설정이 아직 없습니다" 경고가 있으면 5장 값을 넣고 다시 실행합니다.

### 8-2. Deploy (첫 배포) — 약 15~25분
1. Variables 에 **`DEPLOY_ENABLED` = `true`** 추가
2. **Deploy** → Run workflow → `action: deploy` 그대로 → Run workflow
   - 이후에는 main 브랜치에 변경이 올라갈 때마다 **자동으로** 배포됩니다.
3. 마지막 "HTTPS check" 단계가 성공이면 `https://mengxiang15.com` 이 열립니다. 노란 경고면 DNS 반영이 아직인 것이니 30분쯤 뒤에 주소를 직접 열어 봅니다(인증서는 서버가 자동으로 받음).
4. **프로그램 패키지 공개로 바꾸기 (처음 한 번)**
   - GitHub 저장소 첫 화면 오른쪽 **Packages → `mengxiang15`** → **Package settings** → 아래 **Danger Zone → Change visibility → Public** → 이름 입력 후 확인
   - 이유: 공개 저장소의 공개 패키지는 저장 용량이 무료입니다. 비공개로 두면 무료 용량(작음)을 넘어 배포가 막히거나 요금이 생길 수 있습니다(GitHub 요금 정책 확인 필요). 패키지에는 비밀값이 없습니다(코드와 같은 내용).

### 8-3. Admin create (첫 운영자 계정) — 약 1분
1. 6-3 표의 `ADMIN_EMAIL`, `ADMIN_NAME`, (선택) `ADMIN_PHONE`, `ADMIN_INITIAL_PASSWORD` 를 Secrets 에 넣습니다.
2. **Admin create (첫 운영자 계정)** → Run workflow
3. 성공하면 `https://mengxiang15.com/admin/login` 에서 그 이메일·비밀번호로 로그인합니다. 로그인 후 비밀번호를 바꾸고, 회사 비밀번호 관리 도구에 보관합니다.
4. **바로 4개 Secret 삭제**: `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PHONE`, `ADMIN_INITIAL_PASSWORD`
- "운영자 계정이 이미 있습니다"가 나오면 이미 만들어진 것입니다. Secret만 지우면 됩니다.

### 8-4. Check ready (운영 상태 점검) — 언제든
1. **Check ready (운영 상태 점검)** → Run workflow (`run_backup` 을 체크하면 지금 백업도 한 번 실행)
2. 결과의 `[실패]` 항목이 남은 할 일입니다. 출시 전에는 실패 0개가 목표입니다.
   - 알림톡·메일 발송은 계정·템플릿 승인 전이라 '발송 안 함' 경고가 정상입니다(안내 3·4 이후 설정).
3. 백업 결과 줄에 `backup OK` 와 `storage backup OK` 가 매일 찍히는지 가끔 확인합니다.

### 되돌리기(롤백)
새 버전에 문제가 있으면: **Deploy → Run workflow → `action: rollback`** (tag 칸 비우면 바로 전 버전). 서버가 새 버전 시작에 실패하면 자동으로도 전 버전으로 돌아갑니다.

## 9. 정리 확인과 Claude에게 알려 줄 것

**Secrets 최종 상태** (이것만 남아 있으면 정상)
- `SERVER_HOST`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` (+ 선택: `BACKUP_S3_*`)

**Variables 최종 상태**
- `DEPLOY_ENABLED`=`true`, `ACME_EMAIL`, `BACKUP_S3_BUCKET` (+ 넣었다면 `DOMAIN`)

**Claude(개발 담당)에게 보낼 내용** — 값이 아니라 "했다/안 했다"와 공개 정보만
- [ ] 서버 사양(vCPU/메모리), Ubuntu 버전, 추가 디스크 100GB 붙임 여부
- [ ] 공인 IP (비밀 아님)
- [ ] 백업 버킷 이름, 암호화 옵션을 켰는지
- [ ] 각 자동 작업 결과(성공/실패)와 실행 화면 주소(URL). 실패했다면 빨간 줄의 문구 복사
- [ ] Check ready 결과 전문 (비밀값은 들어 있지 않습니다)
- [ ] `SERVER_ROOT_PASSWORD`, `BOOTSTRAP_GH_TOKEN`, `ADMIN_*` Secrets 삭제와 토큰 삭제 완료 여부
- [ ] 패키지를 Public 으로 바꿨는지
- [ ] 보내지 않을 것: 비밀번호, Access/Secret Key, `.pem` 파일, 토큰 값

## 자주 생기는 문제

| 증상 (빨간 줄 문구) | 원인과 해결 |
|---|---|
| "서버 22 번 포트에 연결할 수 없습니다" | 서버가 `운영중`인지, `SERVER_HOST`가 공인 IP인지, ACG에 TCP 22가 있는지 확인 |
| "root 로 접속하지 못했습니다" | `SERVER_ROOT_PASSWORD`를 3장 10번에서 다시 복사해 새로 저장(앞뒤 공백 주의) |
| "BOOTSTRAP_GH_TOKEN 으로 … 접근할 수 없습니다" | 6-2에서 저장소 선택·Secrets Read and write·만료일 확인 후 새 토큰 |
| "ACME_EMAIL … 없습니다" | Variable `ACME_EMAIL` 추가 |
| Deploy의 pull 단계에서 `denied` / `unauthorized` | 8-2의 4번(패키지 Public) 후 Deploy → `redeploy`, tag 칸에 실패한 버전(12자리) 입력 |
| HTTPS check 경고 | DNS 반영 대기(7장). 30분~몇 시간 뒤 주소 직접 열기. 계속 안 되면 ACG 80/443 확인 |
| "data disk is not mounted" | NCP 콘솔에서 `m15-data` 스토리지가 서버에 연결되어 있는지 확인 후 Claude에게 알림 |
