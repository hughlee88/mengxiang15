# DB 복구 절차 (restore.md)

> 언제 쓰나: 서버 고장, 실수로 데이터 삭제, 잘못된 배포로 데이터가 망가졌을 때.
> 무엇을 되살리나: 매일 새벽 `backup.sh`가 Object Storage에 올린 DB 백업 파일(`.dump`).
> 사진·동영상은 Object Storage에 따로 있으므로 이 절차와 관계없이 그대로 남아 있다.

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

1. 새 서버를 만들고 `deploy/README.md` 4.2~4.4절대로 준비한다(Docker, deploy 사용자, `.env`, DNS).
   - `.env`는 사업자가 보관 중인 원본(비밀 관리 도구 등)에서 다시 입력한다.
2. 첫 배포 전에 DB만 켠다: `echo APP_TAG=<마지막 정상 태그> > release.env` 후
   `docker compose --env-file .env --env-file release.env up -d --wait postgres`
3. 이 문서 1장 → 3장 → 4-2 → 4-3 순서로 진행한다.
4. DNS의 A 레코드를 새 서버 IP로 바꾼다. 인증서는 Caddy가 자동으로 다시 받는다.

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
