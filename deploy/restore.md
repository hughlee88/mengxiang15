# 복구 절차 (restore.md) — DB와 파일(사진·동영상·서류)

> 언제 쓰나: 서버 고장, 실수로 데이터 삭제, 잘못된 배포로 데이터가 망가졌을 때.
> 무엇을 되살리나: 매일 새벽 04:10 `backup.sh`가 백업 버킷에 올린
> - DB 백업 파일(`db/YYYY/MM/*.dump`) → 1~5장
> - 파일 저장소 사본(`storage/current/`, 지워진 파일은 `storage/deleted/YYYYMMDD/` 30일) → 8장
> 서버의 파일 저장소는 `/opt/mengxiang15/data/storage`(추가 디스크), DB 파일은 `/opt/mengxiang15/data/postgres`.
> 명령은 개발 담당이 deploy 키로 서버에 접속해 실행한다(`ssh deploy@<서버IP>`, 키는 GitHub 시크릿 `DEPLOY_SSH_KEY`와 같은 것 — 개발 담당 PC의 별도 키를 `authorized_keys`에 추가해 쓰는 것을 권장).

## 0. 먼저 알아 둘 것

- 복구하면 DB가 **백업 시점으로 돌아간다.** 백업 이후에 들어온 문의·정산 기록은 사라진다.
  - 그래서 복구 전에 **지금 상태도 백업 한 번** 떠 둔다(2장). 나중에 빠진 데이터를 찾아 옮길 수 있다.
- 복구 중에는 사이트를 잠시 멈춘다. 가능하면 고객이 적은 시간에 한다.
- 비밀번호·키는 서버의 `/opt/mengxiang15/.env`에만 있다. 채팅이나 메일로 보내지 않는다.

## 1. 어떤 백업으로 되돌릴지 고르기

```bash
ssh deploy@<서버IP>
cd /opt/mengxiang15
./backup.sh list
```
- 파일 이름이 날짜·시간이다. 예: `db/2026/12/mengxiang15-20261215-041000.dump` → 2026년 12월 15일 04:10 백업
- 문제가 생기기 **직전** 파일을 고른다. 아래 예에서는 `20261215-041000`을 쓴다.

## 2. 지금 상태 백업해 두기 (안전장치)

```bash
./backup.sh
```
`backup OK` 가 나오면 다음 단계로 간다. (DB가 아예 안 켜져서 실패하면 건너뛴다.)

## 3. 백업 파일 내려받기

```bash
./backup.sh fetch db/2026/12/mengxiang15-20261215-041000.dump     # 1장 목록의 경로를 그대로 붙여 넣기
```
- `...dump: OK` 가 나와야 한다. `FAILED`면 파일이 손상된 것이니 다른 날짜 파일을 고른다.
- 파일은 `/var/backups/mengxiang15/restore/` 에 저장된다.

## 4. 복구하기

### 4-1. 사이트 멈추기 (DB는 켜 둔다)
```bash
cd /opt/mengxiang15
docker compose --env-file .env --env-file release.env stop app worker
```

### 4-2. 백업을 DB에 덮어쓰기
같은 서버 DB든 NCP Cloud DB든 명령은 같다(`.env`의 `DATABASE_URL`이 가리키는 DB에 복원된다).
```bash
./backup.sh restore /var/backups/mengxiang15/restore/mengxiang15-20261215-041000.dump
```
- 확인 문구가 나오면 `RESTORE`를 대문자로 입력한다.
- 한 번에 처리된다(`--single-transaction`). 중간에 오류가 나면 **전부 취소**되고 원래 상태가 유지된다. 오류 메시지를 그대로 개발 담당에게 전달한다.

### 4-3. 사이트 다시 켜기
```bash
./deploy.sh status                       # 현재 태그 확인
./deploy.sh deploy "$(sed -n 's/^APP_TAG=//p' release.env)"   # 마이그레이션 확인 + 재시작 + 헬스체크
```

## 5. 잘 되었는지 확인

- [ ] 휴대폰으로 사이트 첫 화면이 열린다
- [ ] 관리자 로그인 → 매물 목록, 최근 문의, 매장 목록이 보인다
- [ ] 가장 최근 문의의 날짜가 고른 백업 시각 직전이다
- [ ] 정산 화면 합계가 백업 시점 기준으로 맞다
- [ ] 다음 날 새벽 백업이 정상으로 올라갔다(`./backup.sh list`)

## 6. 새 서버로 옮겨서 복구해야 할 때 (서버 자체가 고장)

**A. 추가 디스크(`m15-data`)가 살아 있을 때 (가장 빠름)**
1. NCP 콘솔에서 옛 서버에서 스토리지를 분리 → 새 서버(`docs/owner-05-ncp-server.md` 1~3장)에 연결.
2. GitHub 시크릿 `SERVER_HOST`를 새 IP로, `DEPLOY_KNOWN_HOSTS`는 **삭제**(새 서버 호스트 키를 다시 받음), `SERVER_ROOT_PASSWORD`·`BOOTSTRAP_GH_TOKEN`을 다시 넣고 `Server bootstrap` 실행. 부트스트랩은 `m15data` 라벨 디스크를 포맷하지 않고 그대로 연결한다. `DEPLOY_SSH_KEY`가 있으면 그 키를 새 서버에 설치한다.
3. `.env`: 디스크에는 없다(`/opt/mengxiang15/.env`는 루트 디스크). 부트스트랩이 새로 만들면 **DB 비밀번호가 달라져** 기존 DB에 접속할 수 없다 → 사업자 비밀번호 관리 도구에 보관한 원본 `.env`로 바꾼다(개발 담당이 화면 공유로). 원본이 없으면 새 `POSTGRES_PASSWORD`로 DB 사용자 비밀번호를 바꾼다:
   `docker compose --env-file .env --env-file release.env exec postgres psql -U mengxiang15 -d mengxiang15 -c "ALTER USER mengxiang15 PASSWORD '<.env의 값>'"` (postgres 컨테이너 안에서는 로컬 접속이 비밀번호 없이 허용됨 — 이미지 기본값, 확인 필요). `IP_HASH_SECRET`도 원본 값으로 되돌린다.
4. 가비아 DNS A 레코드를 새 IP로 → `Deploy`(`redeploy`, 마지막 정상 태그).

**B. 디스크까지 잃었을 때 (백업에서 복구)**
1. 새 서버 + 새 추가 디스크 → `Server bootstrap` (위 A-2와 같음, 새 `.env` 생성. 가능하면 원본 `.env`의 `IP_HASH_SECRET`으로 교체)
2. 첫 배포 전에 DB만 켠다: `echo APP_TAG=<마지막 정상 태그> > release.env` 후
   `docker compose --env-file .env --env-file release.env up -d --wait postgres`
3. 이 문서 1장 → 3장 → 4-2 순서로 DB 복구, 8장으로 파일 복구
4. DNS A 레코드를 새 서버 IP로 → `Deploy`(`redeploy`). 인증서는 Caddy가 자동으로 다시 받는다.

## 7. 정기 복구 연습 (월 1회 권장)

운영 DB를 건드리지 않고, 임시 DB에 복원해 백업이 진짜 쓸 수 있는지 확인한다.
```bash
docker run -d --name restore-test -e POSTGRES_PASSWORD=test postgres:16-alpine
sleep 5
F=/var/backups/mengxiang15/restore/mengxiang15-20261215-041000.dump   # ./backup.sh fetch 로 받은 파일
docker cp "$F" restore-test:/tmp/r.dump
docker exec restore-test sh -c 'createdb -U postgres t && pg_restore -U postgres -d t --no-owner /tmp/r.dump && psql -U postgres -d t -c "\dt"'
docker rm -f restore-test
```
테이블 목록이 나오면 성공. 날짜와 결과를 `docs/ops-checklist.md` 기록란에 적는다.

## 8. 파일(사진·동영상·원본·비공개 서류) 복구

백업 버킷 구조: `storage/current/` = 마지막 백업 시점의 `data/storage` 전체, `storage/deleted/YYYYMMDD/` = 그날 서버에서 지워진 파일(30일 보관).

### 8-1. 실수로 지운 파일 몇 개 되살리기
```bash
cd /opt/mengxiang15
./backup.sh fetch-storage 20261215        # 그날 지워진 파일 → data/storage-restore-<시각>/
ls -R data/storage-restore-*/ | head
# 필요한 파일만 같은 경로로 되돌린다 (소유자 1000:1000 은 fetch-storage 가 맞춰 둠)
sudo cp -a data/storage-restore-<시각>/<경로> data/storage/<경로>
```
- DB에 그 파일을 가리키는 기록이 남아 있어야 화면에 다시 보인다. DB에서도 지워졌다면 3~4장으로 DB도 같은 시점으로 되돌려야 한다(개발 담당 판단).

### 8-2. 저장소 전체 복구 (디스크 고장, 새 서버)
```bash
cd /opt/mengxiang15
./backup.sh fetch-storage                 # storage/current → data/storage-restore-<시각>/ (용량만큼 시간 걸림)
docker compose --env-file .env --env-file release.env stop app worker
sudo mv data/storage "data/storage-old-$(date +%Y%m%d)"   # 남은 것이 있으면 보관
sudo mv data/storage-restore-<시각> data/storage
./deploy.sh deploy "$(sed -n 's/^APP_TAG=//p' release.env)"
```
- 확인: 관리자 화면에서 매물 사진·동영상, 원본 자료, 계약서 사본이 열린다. `Check ready`의 "저장소 쓰기 가능".
- 다 확인되면 `data/storage-old-*`를 지운다(개인정보가 들어 있음).
- 추가 디스크 여유 공간이 저장소 크기의 2배보다 작으면, 먼저 `data/storage`를 비우거나 디스크를 늘린다.
