# Seed accounts (DEV ONLY)

`npm run db:seed` refuses to run when `NODE_ENV=production`. These credentials exist only in local/dev
databases. Never create them on the production server.

| Role | Login | Secret | Links |
|---|---|---|---|
| ADMIN (플랫폼 운영자) | admin@m15.local | `m15-dev-2026!` | — |
| BROKER (대표) | broker1@m15.local | `m15-dev-2026!` | office `seed_office_1` |
| BROKER (직원) | broker2@m15.local | `m15-dev-2026!` | office `seed_office_1` |
| INTERPRETER | interp1@m15.local | `m15-dev-2026!` | — |
| INTERPRETER | interp2@m15.local | `m15-dev-2026!` | — |
| STORE (QR 매장 사장님) | store1@m15.local | `m15-dev-2026!` | store `seed_store_1` (code `S0001`) |
| STORE (QR 매장 사장님) | store2@m15.local | `m15-dev-2026!` | store `seed_store_2` (code `S0002`) |
| SELLER (중고 판매자) | seller1@m15.local | `m15-dev-2026!` | owns shop items `seed_shop_1` (draft), `seed_shop_s2` (pending) |
| AGENCY (여행사) | agency1@m15.local | `m15-dev-2026!` | agency `seed_agency_1` (tours `seed_tour_1/2`, travel products `seed_travel_1/2`) |
| ADVERTISER (광고주) | advertiser1@m15.local | `m15-dev-2026!` | partner page `seed_partner_1` (흑돼지 식당) |
| ADVERTISER (광고주) | advertiser2@m15.local | `m15-dev-2026!` | partner page `seed_partner_2` (환전소) |
| CUSTOMER | wechatId `demo_wechat_01` | PIN `258014` | browser visitor id `v00000000000000000000000000000d01` |

Staff log in at `POST /api/auth/login` (email + password); customers at `POST /api/auth/customer/login`
(wechatId + PIN, wechatId is case-insensitive).

Seeded data
- Broker office `seed_office_1` (5 legal office fields filled with KOREAN sample values + published zh-CN office translation)
- Listings: raw free-text legal values (addr, mgmtItems, floor, moveIn, parking) are Korean; each listing has a ko original row (draft) and a zh-CN row whose `fields` hold the translations (published for approved listings)
- Rental listings `seed_r1`–`seed_r4`: approved, zh-CN text published, media copied from `demo/media` into `./storage`
- `seed_r5_pending`: pending, 사용승인일·방향 missing → approval is blocked (LEGAL_INCOMPLETE)
- Shop item `seed_shop_1` (draft, 120,000원, seller1): its fee split v1 is copied from the SHOP template on seed
  (`initProductFeeSplitFromTemplate`) — use it to try `GET /api/products/SHOP_ITEM/seed_shop_1/fee-split` as
  ADMIN / seller1 (read-only) / store1 (403)
- Business settings come from the `initial_settings` migration, not the seed. Revenue-split values are NOT settings:
  the `revenue_split_flexible` migration inserts them as DATA (HANDOFF 3.6):
  - party types `pt_broker` 공인중개사(OFFICE) · `pt_platform` 플랫폼(PLATFORM) · `pt_store` QR매장(ATTRIBUTED_STORE) ·
    `pt_interpreter` 통역원(ASSIGNED_INTERPRETER) · `pt_supplier` 판매자·여행사·광고주(PRODUCT_SUPPLIER)
  - fee rule version 1: 임대 임차인 측 4000/4000/600/1400bp, 임대인 측 6000/4000bp, 매매 비어 있음(SALE_RULES_MISSING 경고),
    원 단위 절사, 나머지 → 플랫폼. (QR매장 상담 선지급·최소 보장은 2026-12-01 삭제 — `qr_incentive_simplify` 마이그레이션.
    QR매장 몫 = 배분 규칙표의 `pt_store` 행, 계약 확인 + 대금 집행 완료 시 지급)
  - bracket table of v1: one EXAMPLE row only (주택 임대차 5천만~1억, 0.4%, 한도 30만 원, note "조례 확인 필요") — the
    full table must be confirmed against the 제주특별자치도 중개보수 조례 and entered as a NEW version before W4 settlement
  - commerce templates v1: SHOP / TRAVEL = 플랫폼 1000bp(부가세 별도) + QR매장 0bp, AD = empty
  - rule versions are immutable (DB triggers): change them through the admin API, which creates new versions

- Seed listings carry 물건 번호 `R-00001`…`R-00005` (kept across re-seeds; new listings take the next sequence value).
- Seed inquiry `seed_inq_1`: RENT on `seed_r1`, attributed to `seed_store_1` (AUTO_SINGLE), interpreter `interp1`, status
  CONTACTED (consulted). Try the contract flow: as broker1 `POST /api/inquiries/seed_inq_1/contract-submission`, upload
  the 계약서 사본 with `PUT /api/listings/seed_r1/raw?purpose=contract&name=…`, then as admin `POST …/confirm`.
  Re-seeding deletes its contract submission and resets the inquiry (a Contract created earlier stays — snapshots are immutable).
- Auto translation: set `TRANSLATOR=dev` in `.env` and enable the `autoTranslate` feature flag to get fake
  "[机器翻译] …" / "[MT] …" drafts when Korean text is saved.

Re-running the seed resets the seed listings/media and the seed users' passwords, lockouts and status. The seed shop
item's fee split is only created once (existing versions are immutable and kept).

W2 (QR stores / inquiries / notifications)
- Stores (photos from `demo/media`, thumbnails via ffmpeg): `seed_store_1` S0001 示例 便利店 (ACTIVE), `seed_store_2` S0002
  노형 카페 (ACTIVE), `seed_store_3` S0003 연동 마트 (SUSPENDED → never recorded / offered). Codes come from `store_code_seq`
  on first creation and never change; a new store created in the admin API gets the next number.
- Staff phones (fake 010-0000-xxxx) on admin / broker1 / interp1 so KAKAO outbox rows are created; broker2 / interp2 have
  none → their KAKAO rows are SKIPPED (NO_MOBILE_NUMBER). The dev senders only write JSON files to `storage/outbox/`.
- Scans: the demo customer scanned S0001 (3 days ago), S0002 (1 day ago) and the suspended S0003 → logged in as
  `demo_wechat_01`, `GET /api/public/inquiries/store-candidates` returns mode `CHOICE` with S0002, S0001. Anonymous
  visitors `v…a01`–`v…a03` scanned S0001 / S0002 (store dashboards).
  Try a real scan: open `http://localhost:3000/?s=S0002` (redirects to `/zh-CN`, the scan is recorded after the response).
- Inquiries (created once; attribution / assignment history is append-only, so re-seeding does not reset them):
  - `seed_inq_1` RENT R-00001, CONTACTED + consulted, S0001 (AUTO_SINGLE), interp1 — contract-submission playground
  - `seed_inq_2` RENT R-00002, NEW, created 40 min before seeding, no response → **overdue** (15-minute reminder), S0002 (CUSTOMER_CHOICE)
  - `seed_inq_3` RENT R-00003, NEW, S0001 (AUTO_SINGLE), assigned to interp2 (interp2 sees only this one)
  - `seed_inq_4` ASK (자문), CLOSED, no store (NONE)
  - `seed_inq_5` RENT R-00001 by the member `demo_wechat_01`, 3 people (over the recommended 2 → `overPeople`), CONTACTED, S0002, interp1
- Run background work once: `npm run worker -- --once` (dev senders) or `POST /api/admin/jobs/run` as admin.

W3 (content: 购物 / 景点 / 商家 / 房产 매매) — `prisma/seed-content.ts`
- Shop items (demo x1–x7, platform, approved, ko original + published zh-CN): `seed_shop_x1` 명품 새 상품 (photo + video,
  정품 감정 확인), `seed_shop_x2` 명품 중고, `seed_shop_x3`/`x4` 생활용품 중고 (하자 설명), `seed_shop_x5` 생활용품 새 상품,
  `seed_shop_x6`/`x7` SPECIAL OFFER. seller1: `seed_shop_1` draft (its zh-CN row is an unpublished machine-style draft),
  `seed_shop_s2` pending (approval queue `GET /api/admin/content/pending`).
- Agency `seed_agency_1` 드림 여행사 (agency1): tours `seed_tour_1` 성산일출봉, `seed_tour_2` 우도; travel products
  `seed_travel_1` (per person, 2–10명, linked to seed_tour_1), `seed_travel_2` (per vehicle, ≤4명, linked to seed_tour_2).
- Partners `seed_partner_1` (advertiser1) / `seed_partner_2` (advertiser2): intro video + 2 photos, benefit text, AD fee split (empty).
- Fee splits v1 for every shop item / travel product / partner are copied from the templates once.
- Estate listings `seed_e1` E-… 노형동 아파트 매매 (5.5억, area nohyeong) and `seed_e2` E-… 토지 매매 (land: lot / zoning, no ★
  items) — try `POST /api/public/inquiries {kind:"LAND_REPORT", listingId:"seed_e2", …}`.
- Store names: S0001 nameZh 示例便利店 / nameEn Sample Mart, S0002 nameZh 老衡咖啡（示例）.
- Content media live under `storage/media/<owner type>/<id>/…` (processStatus ready; the media worker backfills video posters).
