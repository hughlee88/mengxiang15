# 시험 운영 안내 (서버 구매 전에 미리 써 보기)

> 대상: 사업자(스키즈몰 주식회사). 개발 지식 없이 따라 할 수 있게 썼습니다.
> 목적: 실제 서버(네이버 클라우드, 서울)를 사기 전에 화면과 업무 흐름을 직접 눌러 보는 것.
>
> **꼭 지킬 것**
> - 시험용입니다. 실제 고객, 실제 개인정보(실명, 전화번호, 위챗 ID, 여권 정보 등)를 넣지 마세요.
> - 카카오 알림톡과 이메일은 **실제로 발송되지 않습니다.** 보냈을 내용은 운영자 화면의 `/admin/outbox`(알림 보관함)에서 봅니다.
> - 화면 위쪽에 "시험 운영" 표시가 나옵니다. 실제 서버에는 나오지 않습니다.

---

## 0. 어떤 방법을 고를지

| | ① 내 PC (Docker Desktop) | ② GitHub Codespaces (클라우드 PC) | ③ Claude Code에게 맡기기 |
|---|---|---|---|
| 한 줄 설명 | 내 컴퓨터에 프로그램을 띄움 | GitHub가 빌려주는 인터넷 속 컴퓨터에 띄움 | 내 PC의 Claude Code가 ①을 대신 해 줌 |
| 준비물 | Windows 또는 Mac, Docker Desktop 설치 | GitHub 계정, 인터넷 브라우저 | ①의 준비물 + Claude Code |
| 휴대폰으로 열기 | 같은 와이파이에 연결된 휴대폰만 가능 | 어디서든 가능(포트를 '공개'로 바꾼 경우) | ①과 같음 |
| 속도 | PC 성능에 따름. 처음 준비 10~20분 | 처음 준비 10~20분 | ①과 같음 |
| 비용 | 없음 | 무료 사용 시간 안에서는 없음 (GitHub 설정에서 확인) | Claude Code 사용 요금 |
| 이런 분께 | PC에 프로그램 설치가 괜찮은 분 | PC에 아무것도 설치하고 싶지 않은 분 | 명령어 입력이 부담스러운 분 |

**중국 고객 환경 시험은 여기서 하지 마세요.**
- ①은 내 PC와 같은 와이파이에서만 열리므로, 중국 유심 로밍 휴대폰으로 열어도 실제 중국 고객이 겪는 속도와 다릅니다.
- ②의 주소는 GitHub 쪽 주소(`…app.github.dev`)라서 중국에서는 느리거나 막힐 수 있습니다. 실제 서비스 주소와 전혀 다릅니다.
- 진짜 중국 접속 시험(로밍, 위챗 내장 브라우저)은 **서울 리전 실제 서버**를 만든 뒤 `docs/ops-checklist.md` 8장대로 합니다.

---

## 1. 내 PC에서 띄우기 (Docker Desktop)

### 1-1. Docker Desktop 설치 (처음 한 번)
1. 공식 사이트에서 내려받습니다: https://www.docker.com/products/docker-desktop/
   - Windows: "Download for Windows" (설치 중 **WSL 2** 사용 항목이 나오면 켠 상태로 둡니다)
   - Mac: 내 Mac의 칩 종류에 맞는 것 (화면 왼쪽 위 사과 메뉴 → 이 Mac에 관하여 → 'Apple M1/M2/M3…'이면 **Apple Silicon**, 'Intel'이면 **Intel chip**)
2. 설치 후 Docker Desktop을 실행합니다. 처음 실행 때 나오는 약관 동의, 로그인(건너뛰기 가능)을 마칩니다.
3. 왼쪽 아래(또는 위 메뉴 막대의 고래 아이콘)에 **Engine running / 실행 중**이 보이면 준비 완료입니다.
4. (권장) Docker Desktop 설정 → Resources에서 메모리를 **4GB 이상**으로 둡니다. 너무 작으면 준비 단계가 실패합니다.

> 회사 PC라 설치가 막혀 있거나, Docker Desktop 사용 조건(회사 규모에 따라 유료일 수 있음)이 걱정되면 Docker 공식 사이트의 요금 안내를 확인하거나 ② Codespaces를 쓰세요.

### 1-2. 프로그램 받기
둘 중 하나를 합니다.
- **ZIP으로 받기 (쉬움)**: https://github.com/hughlee88/mengxiang15 → 초록색 **Code** 버튼 → **Download ZIP** → 원하는 곳에 압축 풀기 (예: 바탕화면의 `mengxiang15-main` 폴더)
- **git으로 받기**: `git clone https://github.com/hughlee88/mengxiang15.git`

### 1-3. 시작하기
**Windows**
1. 압축 푼 폴더 안의 `deploy\trial` 폴더를 엽니다.
2. 폴더 창 주소 표시줄에 `powershell` 이라고 입력하고 Enter → 파란(또는 검은) 창이 열립니다.
3. 아래를 붙여 넣고 Enter:
   ```
   powershell -ExecutionPolicy Bypass -File .\start.ps1
   ```

**Mac**
1. '터미널' 앱을 엽니다.
2. `cd ` (cd 뒤에 한 칸 띄움)를 입력한 뒤 `deploy/trial` 폴더를 터미널 창으로 끌어다 놓고 Enter.
3. 아래를 붙여 넣고 Enter:
   ```
   bash start.sh
   ```

스크립트가 하는 일:
1. 설정 파일 `.env`를 만듭니다(`.env.example`을 복사하고 시험용 무작위 값을 넣음). 데모 데이터는 기본으로 들어갑니다(`TRIAL_DEMO=1`).
2. 프로그램을 만들고 시작합니다. **처음에는 10~20분** 걸립니다. 글자가 계속 올라가면 정상입니다.
3. 운영자 계정이 없으면 **이메일, 이름, 비밀번호(영문자와 숫자를 섞어 10자 이상, 이메일 아이디가 들어가면 안 됨)** 를 물어봅니다. 비밀번호는 입력해도 화면에 안 보이는 것이 정상입니다.
4. 마지막에 접속 주소를 알려 줍니다.

### 1-4. 접속하기
- 이 PC에서: http://localhost:3000
- 운영자 화면: http://localhost:3000/admin → 방금 만든 운영자 계정으로 로그인
- 휴대폰: PC와 **같은 와이파이**에 연결한 뒤, 스크립트가 알려 준 `http://192.168.x.x:3000` 같은 주소를 휴대폰 브라우저에 입력합니다.

> **Windows 방화벽 창이 뜨면**: "Docker Desktop Backend"(또는 비슷한 이름)의 접근을 **개인 네트워크**에 허용합니다.
> 휴대폰에서 안 열리면 6장 '문제 해결'을 보세요.

> 주소창에 "주의 요함 / 안전하지 않음"이 보이는 것은 시험 운영이 https(자물쇠)를 쓰지 않기 때문이며 정상입니다. 실제 서버는 https로 운영합니다.

### 1-5. 운영자 계정을 더 만들고 싶을 때
- Windows: `powershell -ExecutionPolicy Bypass -File .\start.ps1 admin`
- Mac: `bash start.sh admin`

---

## 2. GitHub Codespaces에서 띄우기 (설치 없이)

1. GitHub에 로그인한 상태로 https://github.com/hughlee88/mengxiang15 를 엽니다.
2. 초록색 **Code** 버튼 → **Codespaces** 탭 → **Create codespace on main**.
3. 브라우저 안에 편집기 화면이 열리고 준비가 시작됩니다. **처음에는 5~10분** 걸립니다(프로그램 설치, 시험용 DB 준비). 아래쪽 터미널에 "준비 완료"가 보일 때까지 기다립니다.
4. 아래쪽 **터미널(TERMINAL)** 에 다음을 붙여 넣고 Enter:
   ```
   bash deploy/trial/codespaces.sh --demo
   ```
   - 5~10분 뒤 데모 계정 목록이 나오면 **메모**해 둡니다.
   - 운영자 계정이 없으면 이메일·이름·비밀번호를 물어봅니다.
   - 마지막에 `https://…-3000.app.github.dev` 같은 **접속 주소**가 나옵니다.
5. **휴대폰에서 열기 (포트 공개)**: 스크립트가 자동으로 공개로 바꾸지 못했다고 나오면,
   아래쪽 **포트(PORTS)** 탭 → `3000` 줄에서 마우스 오른쪽 클릭 → **포트 표시 유형(Port Visibility)** → **공개(Public)**.
   그런 다음 접속 주소를 휴대폰 브라우저에 입력합니다. (공개로 바꾸지 않으면 GitHub 로그인 화면이 나옵니다.)
   - 공개 상태에서는 **주소를 아는 누구나** 열 수 있습니다. 시험용 데이터만 쓰세요.
6. 운영자 화면: 접속 주소 뒤에 `/admin`을 붙입니다.

**끝나면 꼭 멈추기**
- 터미널에서 `Ctrl + C` 로 프로그램을 멈춥니다.
- https://github.com/codespaces 에서 해당 codespace 옆 `…` → **Stop codespace**.
- 켜 두면 무료 사용 시간이 계속 줄어듭니다. 무료 사용 시간·저장 용량은 정해져 있으니 GitHub 설정(Settings → Billing)에서 확인하세요.
- 다시 쓸 때는 같은 페이지에서 codespace를 열고, 코드가 바뀌지 않았다면 `bash deploy/trial/codespaces.sh --no-build` 로 빠르게 시작합니다.
- 시험 데이터를 모두 지우려면 codespace 자체를 **Delete** 합니다.

---

## 3. Claude Code에게 맡기기

내 PC에 Claude Code가 설치되어 있고, 1-1(Docker Desktop 설치)과 1-2(프로그램 받기)를 마친 상태에서, 받은 폴더를 Claude Code로 연 뒤 아래 문장을 그대로 붙여 넣습니다.

```
docs/trial-run.md의 '1. 내 PC에서 띄우기' 방법으로 시험 운영을 띄워 줘.
데모 데이터를 넣고(TRIAL_DEMO=1), 운영자 계정을 만들어 줘. 운영자 이메일과 이름은 나에게 물어보고,
비밀번호는 내가 직접 입력할 수 있게 스크립트를 실행할 때 알려 줘.
끝나면 이 PC 주소, 같은 와이파이 휴대폰 주소, 운영자 화면 주소, 데모 계정 목록을 정리해서 알려 줘.
deploy/trial 밖의 파일은 바꾸지 말고, 문제가 생기면 무엇이 문제인지 쉬운 말로 설명해 줘.
```

> Claude Code가 Docker Desktop 설치나 결제, 계정 가입을 대신 할 수는 없습니다. 그런 단계가 나오면 직접 해 주세요.

---

## 4. 시험 운영 체크리스트

데모 계정 목록은 데모 데이터를 넣을 때 화면에 나옵니다. 놓쳤다면:
- 내 PC: `deploy/trial` 폴더에서 `docker compose logs init`
- Codespaces: `bash deploy/trial/codespaces.sh --demo` 를 처음 실행했을 때의 화면(다시 보려면 아래 5장 초기화 후 재실행)

각 역할로 로그인해서 아래를 눌러 봅니다. 확인한 항목에 표시하고, 이상한 점은 화면 캡처와 함께 메모합니다.

**고객 (중국 관광객, 휴대폰으로)**
- [ ] 첫 화면이 중국어로 나오고 매물 목록·사진·동영상이 열린다
- [ ] 매장 QR 주소(`…/?s=매장코드`)로 들어오면 그 매장을 통해 온 것으로 기록된다
- [ ] 위챗 ID와 PIN으로 가입·로그인, 찜하기, 문의 남기기
- [ ] 쇼핑·여행 상품 보기, 주문하기

**운영자 (`/admin`)**
- [ ] 매물·상품 승인, 필수 항목이 빠진 매물은 승인이 막히는지
- [ ] 문의 목록 확인, 통역원 배정
- [ ] 설정(요율표·배분 규칙 등) 화면 확인. 값을 바꿔 보고 결과 확인
- [ ] 정산·통계 화면 확인
- [ ] **알림 보관함 `/admin/outbox`**: 문의·승인 등 때마다 원래 카카오 알림톡·이메일로 갔어야 할 내용이 여기 쌓이는지 (실제로는 발송되지 않음)
- [ ] 문의에 15분 동안 답하지 않으면 재알림이 보관함에 생기는지

**공인중개사 / 통역원 / QR 매장 / 판매자 / 여행사 / 광고주**
- [ ] 각자 로그인 → 자기 화면에서 할 일(매물 등록, 문의 응대, 내 정산 보기 등)이 자연스러운지
- [ ] 사진(아이폰 사진 포함)·동영상 올리기 → 잠시 뒤 변환되어 보이는지
- [ ] 다른 역할의 화면이나 남의 데이터가 보이지 않는지

**자동 번역**: 시험 운영에서는 실제 번역이 아니라 `[机器翻译] …` 같은 표시가 붙은 가짜 번역이 나옵니다. 흐름만 확인합니다.

---

## 5. 끝내기·초기화

**잠시 멈추기 (데이터 유지)**
- 내 PC: `deploy/trial` 폴더에서 `docker compose stop` → 다시 시작은 1-3의 명령을 다시 실행
- Codespaces: `Ctrl + C`, 그리고 codespace **Stop**

**모두 지우고 처음부터 (주의)**
- 내 PC: `deploy/trial` 폴더에서
  ```
  docker compose down -v
  ```
  **`-v` 를 붙이면 시험 DB, 올린 사진·동영상, 만든 계정이 전부 삭제되고 되돌릴 수 없습니다.** 다시 시작하면 빈 상태(데모 데이터 다시 들어감)로 시작합니다.
- 프로그램 이미지까지 지워 PC 공간을 확보하려면 추가로 `docker image rm mengxiang15-trial:local`
- Codespaces: codespace를 **Delete**

---

## 6. 문제 해결

| 증상 | 해결 |
|---|---|
| "Docker 가 꺼져 있습니다" | Docker Desktop을 실행하고 'Engine running'이 될 때까지 1~2분 기다린 뒤 다시 실행 |
| "port is already allocated" / 3000 포트 사용 중 | 다른 프로그램이 3000번을 쓰는 중. `deploy/trial/.env`에서 `TRIAL_PORT=3001`로 바꾸고 다시 시작 (`APP_ORIGIN`을 직접 적었다면 그 포트도 3001로) |
| Windows: "WSL 2 installation is incomplete" 등 WSL 관련 오류 | Docker Desktop은 Windows에서 WSL 2가 필요합니다. 오류 창의 안내 링크(마이크로소프트 공식)대로 WSL을 설치·업데이트하고 PC를 재시작. "가상화(Virtualization)가 꺼져 있다"는 오류면 PC 제조사 안내에 따라 BIOS에서 가상화를 켭니다(회사 PC면 담당자에게 요청) |
| Windows: 스크립트 실행이 막힘("실행할 수 없습니다", 보안 경고) | 1-3의 `powershell -ExecutionPolicy Bypass -File .\start.ps1` 형태로 실행 |
| Mac(Apple Silicon, M1~): 이상 동작 | Docker Desktop을 **Apple Silicon** 용으로 설치했는지 확인. 이 프로그램은 Apple Silicon에서 그대로 동작하도록 만들어져 있습니다. 처음 준비가 Intel Mac보다 오래 걸릴 수 있습니다 |
| 준비 단계에서 멈추거나 "killed", 메모리 부족 | Docker Desktop 설정 → Resources → 메모리를 4GB 이상으로 올리고 다시 실행 |
| 휴대폰에서 안 열림 | ① 휴대폰과 PC가 **같은 와이파이**인지(휴대폰 데이터·게스트 와이파이 X) ② Windows: 와이파이 네트워크 종류가 **개인(Private)** 인지(설정 → 네트워크 및 인터넷 → 와이파이 → 네트워크 프로필 유형), 방화벽에서 Docker 허용 ③ 회사·카페 와이파이는 기기끼리 연결을 막는 경우가 많음 → 집 와이파이나 휴대폰 핫스팟(PC를 핫스팟에 연결) 사용 ④ 주소가 `http://`로 시작하는지 |
| 휴대폰으로 QR을 찍으면 `localhost` 주소로 감 | `deploy/trial/.env`의 `APP_ORIGIN`을 비워 두고 다시 시작(자동으로 PC 와이파이 주소가 들어감). PC의 와이파이 주소가 바뀌면 다시 시작해야 합니다 |
| 로그인 후 바로 로그아웃됨 / 저장이 안 됨 | 주소가 `localhost`와 `192.168…`로 섞이지 않게 한 가지 주소만 사용. 그래도 안 되면 `docker compose logs app` 결과를 담당자에게 전달 |
| 5분 기다려도 준비되지 않음 | 화면에 나온 기록을 캡처해 담당자나 Claude Code에게 전달. 직접 보려면 `docker compose logs init app` |
| Codespaces: 휴대폰에서 GitHub 로그인 화면이 나옴 | 2장 5번대로 포트를 **공개(Public)** 로 변경 |
| Codespaces: "3000번 포트를 이미 다른 프로그램이 쓰고 있습니다" | 다른 터미널에서 실행 중인 것(예: `npm run dev`)을 `Ctrl + C`로 멈추고 다시 실행 |
